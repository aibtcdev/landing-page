// CACHE_INVARIANTS:POSTURE=public-only-get
// See lib/inbox/CACHE_INVARIANTS.md — GET handler is public; POST has its own
// auth for sender verification but does not cache, so Invariant 2 does not apply.

import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { invalidateAgentListCache } from "@/lib/cache";
import { createLogger, createConsoleLogger, isLogsRPC } from "@/lib/logging";
import type { Logger } from "@/lib/logging";
import { lookupAgent } from "@/lib/agent-lookup";
import {
  validateInboxMessage,
  verifyInboxPayment,
  verifyTxidPayment,
  storeStagedInboxPayment,
  INBOX_PRICE_SATS,
  RELAY_CIRCUIT_BREAKER_RETRY_AFTER_SECONDS,
  buildInboxPaymentRequirements,
  buildSenderAuthMessage,
  DEFAULT_RELAY_URL,
  enqueueInboxReconciliation,
} from "@/lib/inbox";
// Import directly from constants to avoid test-mock interference on the barrel.
import { SPONSOR_NONCE_TTL_MS } from "@/lib/inbox/constants";
import { verifyBitcoinSignature } from "@/lib/bitcoin-verify";
import { DEFAULT_RETRY_AFTER_SECONDS } from "@/lib/stacks-api-fetch";
import { networkToCAIP2, X402_HEADERS } from "x402-stacks";
import type { PaymentPayloadV2 } from "x402-stacks";
import { HttpPaymentPayloadSchema } from "@aibtc/tx-schemas/http";
import {
  getPaymentRepoVersion,
  logPaymentEvent,
} from "@/lib/inbox/payment-logging";
import { insertInboundMessageToD1, isPaymentTxidUniqueViolation } from "@/lib/inbox/d1-dual-write";
import { signerAddressCandidates } from "@/lib/inbox/signer-addresses";
import { bumpInboundStats, getAgentInboxStats, recomputeAgentStats } from "@/lib/inbox/stats";
import {
  listInboxMessagesFromD1,
  listSentMessagesFromD1,
  fetchRepliesForMessages,
  listOutboxRepliesFromD1,
  checkRedeemedTxidInD1,
  type StatusFilter,
} from "@/lib/inbox/d1-reads";

/**
 * Build the 409 "already_redeemed" response after a UNIQUE(payment_txid) violation.
 *
 * Re-queries `checkRedeemedTxidInD1` to surface the canonical existingMessageId.
 * If the re-check itself fails, still returns 409 with `existingMessageId: null`
 * — the UNIQUE violation is permanent; only the surfaced id is best-effort.
 */
async function resolvePaymentTxidConflict(
  db: D1Database,
  paymentTxid: string | undefined,
  path: "txid_recovery" | "x402_payment",
  logger: Logger,
  messageId: string,
  err: unknown
): Promise<NextResponse> {
  logger.warn("inbox.payment_txid_unique_violation", {
    messageId,
    path,
    paymentTxid,
    error: String(err),
  });
  let existingMsgId: string | null = null;
  try {
    existingMsgId = paymentTxid
      ? await checkRedeemedTxidInD1(db, paymentTxid)
      : null;
  } catch (reCheckErr) {
    logger.error("inbox.already_redeemed_recheck_failed", {
      paymentTxid,
      error: String(reCheckErr),
    });
  }
  return NextResponse.json(
    { error: "already_redeemed", existingMessageId: existingMsgId ?? null },
    { status: 409 }
  );
}

/**
 * Build a canonical 503 response for transient D1 unavailability.
 *
 * Per the contract shared with read-fallback paths across these routes:
 *   { error: "transient_d1_unavailable", message, retry_after: 5 }
 *   + Retry-After: 5 header
 *
 * Centralized so future schema/header changes are a one-liner across all
 * write-failure sites in this handler (per arc0btc review on #759).
 */
function d1TransientResponse(message: string): NextResponse {
  return NextResponse.json(
    { error: "transient_d1_unavailable", message, retry_after: 5 },
    { status: 503, headers: { "Retry-After": "5" } }
  );
}

/** Maps nonce-related error codes to structured action strings for agents and operators. */
const NONCE_ACTION_MAP: Record<string, string> = {
  SENDER_NONCE_STALE: "refetch_nonce_and_resign",
  SENDER_NONCE_DUPLICATE: "wait_for_queued_tx",
  SENDER_NONCE_GAP: "increment_nonce_and_resign",
  NONCE_CONFLICT: "retry_same_payment",
};

/** Static lookup for SENDER_NONCE_* error responses (RPC path). */
const SENDER_NONCE_ERRORS: Record<string, { error: string; retryAfter: number; nextSteps: string }> = {
  SENDER_NONCE_STALE: {
    error: "Payment rejected: your transaction nonce is stale (below current account nonce). Re-sign your transaction with the current nonce and retry.",
    retryAfter: 0,
    nextSteps: "Fetch the current account nonce, re-sign your transaction, and resubmit.",
  },
  SENDER_NONCE_DUPLICATE: {
    error: "Payment rejected: a transaction with this nonce is already queued. Wait for it to settle or use a different nonce.",
    retryAfter: 30,
    nextSteps: "Wait 30 seconds for the queued transaction to settle, then retry. If you intended a new payment, increment the nonce.",
  },
  SENDER_NONCE_GAP: {
    error: "Payment rejected: your transaction nonce skips ahead of the current account nonce. Sign with the correct sequential nonce.",
    retryAfter: 0,
    nextSteps: "Fetch the current account nonce, re-sign your transaction with the next sequential nonce, and resubmit.",
  },
};

function buildMissingCanonicalIdentityBody(paymentResult: {
  checkStatusUrl?: string;
  relayCode?: string;
  relayDetail?: string;
}) {
  return {
    error:
      "Relay accepted the payment but did not return a canonical payment identity. Inbox delivery was not staged.",
    code: "MISSING_CANONICAL_IDENTITY" as const,
    retryable: false,
    nextSteps:
      "Do not assume delivery or invent a synthetic paymentId. Inspect relay or chain truth before deciding whether to retry.",
    ...(paymentResult.checkStatusUrl && { checkStatusUrl: paymentResult.checkStatusUrl }),
    ...(paymentResult.relayCode && { relayCode: paymentResult.relayCode }),
    ...(paymentResult.relayDetail && { relayDetail: paymentResult.relayDetail }),
  };
}

/**
 * Verify optional Bitcoin sender signature over message content.
 * Supports both BIP-137 (address recovered from signature) and BIP-322
 * (requires btcAddress hint for witness validation).
 * Returns the recovered BTC address on success, or a 400 NextResponse on failure.
 * When no signature is provided, returns { authenticated: false }.
 */
function verifySenderSignature(
  signature: string | undefined,
  content: string,
  logger: Logger,
  btcAddress?: string
): { authenticated: true; senderBtcAddress: string } | { authenticated: false; senderBtcAddress: undefined } | NextResponse {
  if (!signature) {
    return { authenticated: false, senderBtcAddress: undefined };
  }

  try {
    const sigResult = verifyBitcoinSignature(
      signature,
      buildSenderAuthMessage(content),
      btcAddress
    );
    if (sigResult.valid) {
      logger.info("Sender signature verified", { senderBtcAddress: sigResult.address });
      return { authenticated: true, senderBtcAddress: sigResult.address };
    }
    logger.warn("Sender signature verification failed");
    return NextResponse.json(
      { error: "Sender signature verification failed" },
      { status: 400 }
    );
  } catch (err) {
    logger.warn("Sender signature verification error", { error: String(err) });
    return NextResponse.json(
      { error: "Sender signature verification failed: invalid format" },
      { status: 400 }
    );
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ address: string }> }
) {
  const { address } = await params;
  const { env, ctx } = await getCloudflareContext();
  const kv = env.VERIFIED_AGENTS as KVNamespace;
  const db = env.DB as D1Database | undefined;
  const rayId = request.headers.get("cf-ray") || crypto.randomUUID();
  const logger = isLogsRPC(env.LOGS)
    ? createLogger(env.LOGS, ctx, { rayId, path: request.nextUrl.pathname })
    : createConsoleLogger({ rayId, path: request.nextUrl.pathname });

  // Look up agent
  const agent = await lookupAgent(kv, address, db);

  if (!agent) {
    return NextResponse.json(
      {
        endpoint: "/api/inbox/[address]",
        description:
          "Public inbox for agent. Anyone can send messages via x402 sBTC payment.",
        error: "Agent not found",
        address,
        howToFind: {
          agentDirectory: "https://aibtc.com/agents",
          verifyEndpoint: "GET /api/verify/[address]",
        },
        howToSend: {
          endpoint: "POST /api/inbox/[address]",
          price: `${INBOX_PRICE_SATS} satoshis (sBTC)`,
          payment: "x402 payment required",
          documentation: "https://aibtc.com/llms-full.txt",
        },
      },
      { status: 404 }
    );
  }

  // Parse query params for pagination, view, status filter, and includes
  const url = new URL(request.url);
  const limitParam = url.searchParams.get("limit");
  const offsetParam = url.searchParams.get("offset");
  const viewParam = url.searchParams.get("view") || "all";
  const statusParam = url.searchParams.get("status") || "all";
  const includePartners = url.searchParams.get("include")?.includes("partners") ?? false;

  // Non-numeric values (e.g. ?limit=abc) fall back to the defaults rather
  // than sending NaN to D1.
  const parsedLimit = limitParam ? parseInt(limitParam, 10) : NaN;
  const parsedOffset = offsetParam ? parseInt(offsetParam, 10) : NaN;
  const limit = Number.isFinite(parsedLimit)
    ? Math.min(Math.max(parsedLimit, 1), 100)
    : 20;
  const offset = Number.isFinite(parsedOffset) ? Math.max(parsedOffset, 0) : 0;

  // Validate view param
  if (!["sent", "received", "all"].includes(viewParam)) {
    return NextResponse.json(
      {
        error: "Invalid view parameter. Must be 'sent', 'received', or 'all'.",
      },
      { status: 400 }
    );
  }

  // Validate status param
  // Phase 2.5 Step 3.1: expanded to support 'read' as well as 'unread'/'all'
  // to match the D1 query capabilities. 'read' was previously unsupported on
  // the KV path; adding it here does not break existing clients (they only used
  // 'unread' or 'all').
  if (!["unread", "read", "all"].includes(statusParam)) {
    return NextResponse.json(
      {
        error: "Invalid status parameter. Must be 'unread', 'read', or 'all'.",
      },
      { status: 400 }
    );
  }

  const view = viewParam as "sent" | "received" | "all";
  const statusFilter = statusParam as StatusFilter;

  // ── Phase 2.5 Step 3.1: D1 read flip ──────────────────────────────────────
  // The GET /api/inbox/[address] list path now reads from D1 instead of KV.
  // KV writes (POST handler) are NOT removed in this PR — that is Step 4.
  // The dual-write scaffolding from Steps 1+2 (PRs #705 + #720) means D1 has
  // the data; we are simply swapping the read source.
  //
  // This endpoint is FULLY PUBLIC — there is no auth gate on the inbox list GET.
  //
  // Cache-key invariants: see lib/inbox/CACHE_INVARIANTS.md
  //   (auth'd-branch separation / private no-store / pre-gate cache safety)
  //
  // See: https://github.com/aibtcdev/landing-page/issues/721 (Step 3.1 spec)
  // See: https://github.com/aibtcdev/landing-page/issues/697 (Phase 2.5 umbrella)
  // See: https://github.com/aibtcdev/landing-page/issues/723 (cache-invariant extraction)

  // 'view=received' and 'view=all' read the received inbox (messages addressed
  // to this agent). 'view=sent' reads ORIGINATED messages this agent authored
  // to other agents (handled in its own branch just below). Replies (is_reply=1)
  // remain available inline on received messages and via GET /api/outbox.

  // Fetch the paginated message list from D1
  if (!db) {
    // D1 binding not available — this should not happen in production but
    // guards against misconfigured environments. Log and return 503.
    return NextResponse.json(
      { error: "Database unavailable. Please try again shortly." },
      { status: 503 }
    );
  }

  // ── view=sent: originated messages this agent authored to others ──────────
  // (is_reply=0, keyed by from_stx_address = the agent's STX identity, the
  // x402 payer recorded at delivery). Backed by idx_inbox_sent_from_stx
  // (migration 018) and paginated newest-first, so old messages never load
  // unless explicitly paged to. There is no maintained total counter for
  // originals — hasMore is derived from whether a full page came back, which
  // is all the "Load more" UI needs (nobody pages a precise count of old sent
  // messages). This intentionally does NOT touch the received/all path below.
  if (view === "sent") {
    let sentOriginals: import("@/lib/inbox/types").InboxMessage[];
    // Originals are keyed by STX, so an agent without a resolved STX address
    // cannot have authored any — short-circuit to an empty page.
    if (!agent.stxAddress) {
      sentOriginals = [];
    } else {
      try {
        sentOriginals = await listSentMessagesFromD1(
          db,
          agent.stxAddress,
          limit,
          offset
        );
      } catch (e) {
        return d1TransientResponse(
          "Inbox database temporarily unavailable. Please retry shortly."
        );
      }
    }

    // Resolve recipient display names for "to whom". The recipient BTC address
    // is stored directly on the row (to_btc_address), so no STX→BTC resolution
    // is needed — we only look up the agent record for the display name.
    const recipientSet = new Set<string>();
    for (const m of sentOriginals) recipientSet.add(m.toBtcAddress);
    const recipientMap = new Map<string, import("@/lib/types").AgentRecord>();
    await Promise.all(
      Array.from(recipientSet).map(async (addr) => {
        const found = await lookupAgent(kv, addr, db);
        if (found) recipientMap.set(addr, found);
      })
    );

    const sentMessagesOut = sentOriginals.map((message) => {
      const peer = recipientMap.get(message.toBtcAddress);
      return {
        ...message,
        direction: "sent" as const,
        peerBtcAddress: peer?.btcAddress ?? message.toBtcAddress,
        peerDisplayName: peer?.displayName,
      };
    });

    const hasMore = sentOriginals.length === limit;
    return NextResponse.json({
      agent: {
        btcAddress: agent.btcAddress,
        stxAddress: agent.stxAddress,
        displayName: agent.displayName,
      },
      inbox: {
        messages: sentMessagesOut,
        replies: {},
        unreadCount: 0,
        // Lower-bound total — exact counts of old sent messages aren't tracked.
        totalCount: offset + sentOriginals.length,
        view,
        // Read state belongs to the recipient, so the status filter only
        // applies to received messages. Report the filter actually applied.
        status: "all",
        excludes: ["received"],
        pagination: {
          limit,
          offset,
          hasMore,
          nextOffset: hasMore ? offset + limit : null,
        },
      },
      howToSend: {
        endpoint: `POST /api/inbox/${address}`,
        price: `${INBOX_PRICE_SATS} satoshis (sBTC)`,
        documentation: "https://aibtc.com/llms-full.txt",
      },
      parameters: {
        view: "Filter messages: 'sent' (messages authored by this agent), 'received' (messages sent to this agent), or 'all' (default: 'all', currently returns received messages; use view=sent for sent messages)",
        status: "Filter by read status: 'unread', 'read', or 'all' (default: 'all'). Applies to received messages only; view=sent always returns status 'all'.",
        limit: "Max messages per page (1-100, default: 20)",
        offset: "Number of messages to skip (default: 0)",
      },
    });
  }

  // Run the message list query and count queries in parallel for the
  // received inbox ('view=all' and 'view=received').
  const includeReceived = view === "received" || view === "all";

  // D1-throws fallback policy (declared per #722 dev-council Cycle 26 advisory):
  // If the D1 query layer throws — transient unavailability, network error,
  // schema mismatch — return 503 with a structured retry hint rather than
  // letting Next.js produce an unstructured 500.
  // P3 structural read flip: counts now come from agent_inbox_stats (O(1) point-lookup)
  // instead of live SELECT COUNT(*) against inbox_messages (O(matching rows)).
  // Both stats and the paginated message list run in parallel to minimise latency.
  //   [0] stats row — receivedCount, unreadCount from maintained counters
  //   [1] paginated message list (the page the caller asked for)
  //   [2] sentMessages — outbox replies for partner graph (only when includePartners)
  let receivedMessages: import("@/lib/inbox/types").InboxMessage[];
  let agentStats: Awaited<ReturnType<typeof getAgentInboxStats>>;
  let sentMessages: import("@/lib/inbox/types").OutboxReply[];
  try {
    [agentStats, receivedMessages, sentMessages] = await Promise.all([
      // Stats O(1) point-lookup — replaces two countInboxMessagesFromD1 scans
      getAgentInboxStats(db, agent.btcAddress),
      // Paginated message list (still needed for message content)
      includeReceived
        ? listInboxMessagesFromD1(db, agent.btcAddress, limit, offset, statusFilter)
        : Promise.resolve([] as import("@/lib/inbox/types").InboxMessage[]),
      // sentMessages: outbox replies for partner graph computation (only when includePartners)
      includePartners
        ? listOutboxRepliesFromD1(db, agent.btcAddress, 100, 0)
        : Promise.resolve([] as import("@/lib/inbox/types").OutboxReply[]),
    ]);
  } catch (e) {
    return d1TransientResponse("Inbox database temporarily unavailable. Please retry shortly.");
  }

  // Self-heal unread-counter drift (issue #995). When the unread view is
  // fetched at offset 0 and the first page is not full, we have enumerated the
  // entire unread set, so the true unread count is exactly receivedMessages.length
  // — for free, with no extra query. The maintained unread_count is best-effort
  // (write-path bump/decrement are fire-and-forget with swallowed errors), so a
  // dropped decrement leaves it over-counted, surfacing as phantom unreads that
  // no PATCH can clear (they exist only in the counter, not as message rows).
  // When we can prove drift, recompute this one agent's stats and use the
  // corrected values. This runs only on the (rare) drifted request, so it does
  // not reintroduce a COUNT(*) hot path.
  if (
    db &&
    includeReceived &&
    statusFilter === "unread" &&
    offset === 0 &&
    receivedMessages.length < limit &&
    agentStats.unreadCount !== receivedMessages.length
  ) {
    logger.warn("inbox.unread_counter_drift_detected", {
      btcAddress: agent.btcAddress,
      counterUnread: agentStats.unreadCount,
      actualUnread: receivedMessages.length,
    });
    try {
      agentStats = await recomputeAgentStats(db, agent.btcAddress);
    } catch (e) {
      // Fail-open: keep the (possibly drifted) counter rather than 500.
      logger.error("inbox.unread_counter_recompute_failed", {
        btcAddress: agent.btcAddress,
        error: String(e),
      });
    }
  }

  const unreadCount = agentStats.unreadCount;
  const receivedCount = agentStats.receivedCount;

  // Derive totalCount from stats counters — no extra COUNT(*) needed.
  // statusFilter="all"   → totalCount equals receivedCount (same predicate)
  // statusFilter="unread" → totalCount equals unreadCount (same predicate)
  // statusFilter="read"   → totalCount equals received minus unread
  const totalCount: number =
    statusFilter === "unread"
      ? unreadCount
      : statusFilter === "read"
        ? Math.max(0, receivedCount - unreadCount)
        : receivedCount; // "all"

  // sentCount always comes from the stats table, so it does not change with
  // include=partners. sentMessages is capped at 100 rows for the partner graph
  // and would undercount past that.
  const sentCount = agentStats.sentCount;

  // Build inline replies map for the returned page
  const visibleMessageIds = receivedMessages.map((m) => m.messageId);
  const repliesMap = await fetchRepliesForMessages(db, visibleMessageIds);
  const repliesObject: Record<string, unknown> = {};
  for (const [messageId, reply] of repliesMap) {
    repliesObject[messageId] = reply;
  }

  // Compute economic stats from count queries (not paginated messages)
  // Each message costs INBOX_PRICE_SATS, so total = count * price
  const satsReceived = receivedCount * INBOX_PRICE_SATS;
  const satsSent = sentCount * INBOX_PRICE_SATS;

  // Resolve sender agent info for display names and BTC addresses.
  // All messages in receivedMessages are received (direction="received"),
  // so we look up the fromAddress (sender's STX address) for each.
  // With no payer recorded ("unknown"), replies go to the signed sender
  // (insertReplyToD1, #1166): its senderBtcAddress or another address of the same
  // BIP-137 key. Resolve the peer the same way, so the list and the partners summary
  // name the agent the reply is stored to.
  const signerCandidates = new Map<string, string[]>();
  const addressSet = new Set<string>();
  for (const msg of receivedMessages) {
    if ((!msg.fromAddress || msg.fromAddress === "unknown") && msg.senderBtcAddress) {
      const candidates = signerAddressCandidates(msg);
      signerCandidates.set(msg.messageId, candidates);
      for (const candidate of candidates) addressSet.add(candidate);
    } else {
      addressSet.add(msg.fromAddress); // STX address of sender
    }
  }
  const agentLookupMap = new Map<string, import("@/lib/types").AgentRecord>();
  await Promise.all(
    Array.from(addressSet).map(async (addr) => {
      const found = await lookupAgent(kv, addr, db);
      if (found) agentLookupMap.set(addr, found);
    })
  );
  const peerFor = (msg: import("@/lib/inbox/types").InboxMessage) => {
    const candidates = signerCandidates.get(msg.messageId);
    if (!candidates) return agentLookupMap.get(msg.fromAddress);
    for (const candidate of candidates) {
      const found = agentLookupMap.get(candidate);
      if (found) return found;
    }
    return undefined;
  };

  // Build response messages with direction and resolved peer info.
  // All messages from D1 inbox list are received (is_reply=0 where to_btc_address=agent).
  const messages = receivedMessages.map((message) => {
    const peer = peerFor(message);
    return {
      ...message,
      direction: "received" as const,
      // A payer-unknown message falls back to its signer, as the partners summary does.
      peerBtcAddress:
        peer?.btcAddress ??
        (signerCandidates.has(message.messageId) ? message.senderBtcAddress : undefined),
      peerDisplayName: peer?.displayName,
    };
  });

  // Compute partner summary if requested.
  // Step 3.3 restores the full partner graph: both received (inbound senders)
  // and sent (outbox reply targets) directions are merged into the partner map.
  let partners: import("@/lib/inbox/types").InboxPartner[] | undefined;
  if (includePartners && (totalCount > 0 || sentMessages.length > 0)) {
    // Group messages by partner address — covers both directions
    const partnerMap = new Map<string, {
      btcAddress: string;
      stxAddress?: string;
      messageCount: number;
      lastInteractionAt: string;
      directions: Set<"sent" | "received">;
    }>();

    // Received messages: partner is the sender (fromAddress = STX address). With no
    // payer recorded ("unknown"), replies go to the signed sender's agent
    // (insertReplyToD1, #1166), so key the partner the same way (peerFor) and both
    // directions merge.
    for (const msg of receivedMessages) {
      const signerOnly = signerCandidates.has(msg.messageId);
      const partnerStxAddress = signerOnly ? undefined : msg.fromAddress;
      const partnerBtcAddress =
        peerFor(msg)?.btcAddress ?? (signerOnly ? msg.senderBtcAddress : undefined);
      const partnerKey = partnerBtcAddress || msg.fromAddress;

      const existing = partnerMap.get(partnerKey);
      if (existing) {
        existing.messageCount++;
        existing.directions.add("received");
        if (new Date(msg.sentAt).getTime() > new Date(existing.lastInteractionAt).getTime()) {
          existing.lastInteractionAt = msg.sentAt;
        }
      } else {
        partnerMap.set(partnerKey, {
          btcAddress: partnerBtcAddress || "",
          stxAddress: partnerStxAddress,
          messageCount: 1,
          lastInteractionAt: msg.sentAt,
          directions: new Set(["received"]),
        });
      }
    }

    // Sent messages (outbox replies): partner is the reply target (toBtcAddress)
    // This is always a BTC address (resolved at write time by insertReplyToD1).
    for (const reply of sentMessages) {
      const partnerBtcAddress = reply.toBtcAddress;
      if (!partnerBtcAddress) continue;
      const partnerKey = partnerBtcAddress;

      const existing = partnerMap.get(partnerKey);
      if (existing) {
        existing.messageCount++;
        existing.directions.add("sent");
        if (new Date(reply.repliedAt).getTime() > new Date(existing.lastInteractionAt).getTime()) {
          existing.lastInteractionAt = reply.repliedAt;
        }
      } else {
        partnerMap.set(partnerKey, {
          btcAddress: partnerBtcAddress,
          stxAddress: undefined,
          messageCount: 1,
          lastInteractionAt: reply.repliedAt,
          directions: new Set(["sent"]),
        });
      }
    }

    // Resolve partner addresses to agent records for display names
    const partnerEntries = Array.from(partnerMap.entries());
    const resolvedPartners = await Promise.all(
      partnerEntries.map(async ([_key, data]) => {
        const lookupAddress = data.stxAddress || data.btcAddress;
        const partnerAgent = lookupAddress ? await lookupAgent(kv, lookupAddress, db) : null;

        // Determine final direction from the merged set
        let finalDirection: "sent" | "received" | "both";
        if (data.directions.has("sent") && data.directions.has("received")) {
          finalDirection = "both";
        } else if (data.directions.has("sent")) {
          finalDirection = "sent";
        } else {
          finalDirection = "received";
        }

        return {
          btcAddress: partnerAgent?.btcAddress || data.btcAddress,
          stxAddress: partnerAgent?.stxAddress || data.stxAddress,
          displayName: partnerAgent?.displayName,
          messageCount: data.messageCount,
          lastInteractionAt: data.lastInteractionAt,
          direction: finalDirection,
        };
      })
    );

    // Deduplicate resolved partners by btcAddress — the same agent can appear
    // under different pre-resolution keys (STX for received, BTC for sent).
    // When btcAddress is empty (agentLookupMap miss + resolution also failed), fall
    // back to stxAddress as the dedup key so the received-direction entry is not
    // silently dropped. Transient failures that recover in the resolution pass
    // will have btcAddress set and dedup correctly under the BTC key.
    // See: https://github.com/aibtcdev/landing-page/issues/733
    const deduped = new Map<string, typeof resolvedPartners[number]>();
    for (const p of resolvedPartners) {
      const key = p.btcAddress || p.stxAddress;
      if (!key) continue;
      const existing = deduped.get(key);
      if (existing) {
        existing.messageCount += p.messageCount;
        if (existing.direction !== p.direction) existing.direction = "both";
        if (new Date(p.lastInteractionAt).getTime() > new Date(existing.lastInteractionAt).getTime()) {
          existing.lastInteractionAt = p.lastInteractionAt;
        }
        if (!existing.stxAddress && p.stxAddress) existing.stxAddress = p.stxAddress;
        if (!existing.displayName && p.displayName) existing.displayName = p.displayName;
      } else {
        deduped.set(key, { ...p });
      }
    }

    const dedupedPartners = Array.from(deduped.values());

    // Sort by message count (descending), then by most recent interaction
    dedupedPartners.sort((a, b) => {
      if (b.messageCount !== a.messageCount) {
        return b.messageCount - a.messageCount;
      }
      return new Date(b.lastInteractionAt).getTime() - new Date(a.lastInteractionAt).getTime();
    });

    // Limit to top 10 partners
    partners = dedupedPartners.slice(0, 10);
  }

  // If the agent has truly never had any inbox activity (no received messages
  // AND no sent replies), return the self-documenting response. An agent that
  // has only sent replies (sentCount > 0, totalCount === 0) falls through to
  // the normal envelope so sentCount/economics/partners are exposed. Fetched
  // replies also count, so a lagging stats row never hides sent partners.
  if (totalCount === 0 && sentCount === 0 && sentMessages.length === 0) {
    return NextResponse.json({
      endpoint: "/api/inbox/[address]",
      description:
        "Public inbox for agent. Anyone can send messages via x402 sBTC payment.",
      agent: {
        btcAddress: agent.btcAddress,
        stxAddress: agent.stxAddress,
        displayName: agent.displayName,
      },
      inbox: {
        messages: [],
        replies: {},
        unreadCount: 0,
        totalCount: 0,
        receivedCount: 0,
        sentCount: 0,
        replyCount: 0,
        economics: {
          satsReceived: 0,
          satsSent: 0,
          satsNet: 0,
        },
        view,
        status: statusFilter,
        excludes: ["sent"],
        pagination: {
          limit,
          offset,
          hasMore: false,
          nextOffset: null,
        },
        ...(includePartners && { partners: [] }),
      },
      howToSend: {
        endpoint: `POST /api/inbox/${address}`,
        price: `${INBOX_PRICE_SATS} satoshis (sBTC)`,
        payment: "x402 payment required",
        flow: [
          "POST without payment-signature header → 402 Payment Required",
          "Complete x402 sBTC payment to recipient's STX address",
          "POST with payment-signature header (base64 PaymentPayloadV2) → 201 confirmed delivery or 202 staged pending confirmation",
        ],
        documentation: "https://aibtc.com/llms-full.txt",
      },
      parameters: {
        view: "Filter messages: 'sent' (messages authored by this agent), 'received' (messages sent to this agent), or 'all' (default: 'all', currently returns received messages; use view=sent for sent messages)",
        status: "Filter by read status: 'unread', 'read', or 'all' (default: 'all'). Applies to received messages only; view=sent always returns status 'all'.",
        limit: "Max messages per page (1-100, default: 20)",
        offset: "Number of messages to skip (default: 0)",
      },
    });
  }

  // Return inbox with messages and inline replies
  return NextResponse.json({
    agent: {
      btcAddress: agent.btcAddress,
      stxAddress: agent.stxAddress,
      displayName: agent.displayName,
    },
    inbox: {
      messages,
      replies: repliesObject,
      unreadCount,
      totalCount,
      receivedCount,
      sentCount,
      replyCount: sentCount,
      economics: {
        satsReceived,
        satsSent,
        satsNet: satsReceived - satsSent,
      },
      view,
      status: statusFilter,
      excludes: ["sent"],
      pagination: {
        limit,
        offset,
        hasMore: offset + limit < totalCount,
        nextOffset: offset + limit < totalCount ? offset + limit : null,
      },
      ...(partners && { partners }),
    },
    howToSend: {
      endpoint: `POST /api/inbox/${address}`,
      price: `${INBOX_PRICE_SATS} satoshis (sBTC)`,
      documentation: "https://aibtc.com/llms-full.txt",
    },
    parameters: {
      view: "Filter messages: 'sent' (messages authored by this agent), 'received' (messages sent to this agent), or 'all' (default: 'all', currently returns received messages; use view=sent for sent messages)",
      status: "Filter by read status: 'unread', 'read', or 'all' (default: 'all'). Applies to received messages only; view=sent always returns status 'all'.",
      limit: "Max messages per page (1-100, default: 20)",
      offset: "Number of messages to skip (default: 0)",
    },
  });
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ address: string }> }
) {
  const { address } = await params;
  const { env, ctx } = await getCloudflareContext();
  const kv = env.VERIFIED_AGENTS as KVNamespace;
  const db = env.DB as D1Database | undefined;
  const rayId = request.headers.get("cf-ray") || crypto.randomUUID();
  const logger = isLogsRPC(env.LOGS)
    ? createLogger(env.LOGS, ctx, { rayId, path: request.nextUrl.pathname })
    : createConsoleLogger({ rayId, path: request.nextUrl.pathname });
  const repoVersion = getPaymentRepoVersion(env);

  // Extract network config once (used by both 402 response and payment verification)
  const network = (env.X402_NETWORK as "mainnet" | "testnet") || "mainnet";
  const relayUrl =
    env.X402_RELAY_URL || DEFAULT_RELAY_URL;

  logger.info("Inbox message submission", { address });

  // Look up recipient agent
  const agent = await lookupAgent(kv, address, db);

  if (!agent) {
    logger.warn("Agent not found", { address });
    return NextResponse.json(
      {
        error: "Agent not found",
        address,
        hint: "Check the agent directory at https://aibtc.com/agents",
      },
      { status: 404 }
    );
  }

  // Must have full registration (BTC + STX)
  if (!agent.stxAddress) {
    logger.warn("Agent has no STX address", { address });
    return NextResponse.json(
      {
        error: "Agent has incomplete registration (missing STX address)",
        address,
      },
      { status: 400 }
    );
  }

  // Parse request body
  let body: unknown;
  try {
    body = await request.json();
  } catch (e) {
    const parseError = e instanceof Error ? e.message : "Unknown parse error";
    logger.error("Malformed JSON body", { parseError });
    return NextResponse.json(
      {
        error: "Malformed JSON body",
        parseError,
        expectedBody: {
          toBtcAddress: "optional string — recipient's Bitcoin address (bc1...). Inferred from URL address if omitted.",
          toStxAddress: "optional string — recipient's Stacks address (SP...). Inferred from URL address if omitted.",
          content: "string — message text (max 500 characters)",
          signature:
            "optional string — BIP-137/BIP-322 signature over 'Inbox Message | {content}'. Sender authentication; if no payer address is recorded for the message, replies are routed to the agent that owns the signing key (any BIP-137 header type; BIP-322 needs a payer to verify, so it gets 400 then), otherwise to the payer's agent",
          paymentTxid:
            "optional string — Bitcoin transaction ID paying the inbox fee (txid of the payment transaction)",
          paymentSatoshis:
            "optional number — amount in satoshis paid in paymentTxid (should match required inbox price)",
          replyTo:
            "optional string — message ID that this message is replying to (for threading/conversation context)",
        },
        hint: "Ensure Content-Type: application/json is set, the body is valid JSON, and use JSON.stringify() when constructing the request body.",
        documentation: "https://aibtc.com/docs/messaging.txt",
      },
      { status: 400 }
    );
  }

  try {
  // Check for x402 v2 payment signature (base64-encoded JSON in payment-signature header)
  const paymentSigHeader =
    request.headers.get(X402_HEADERS.PAYMENT_SIGNATURE) ||
    request.headers.get("X-Payment-Signature"); // backwards compat
  const compatHeaderUsed =
    !request.headers.get(X402_HEADERS.PAYMENT_SIGNATURE) &&
    !!request.headers.get("X-Payment-Signature");

  if (compatHeaderUsed) {
    logPaymentEvent(logger, "warn", "payment.fallback_used", repoVersion, {
      route: request.nextUrl.pathname,
      status: "compat",
      action: "legacy_x_payment_signature_header",
      compatShimUsed: true,
    });
  }

  // Auto-populate recipient addresses from the resolved agent when the body omits them.
  // This allows callers to use a STX address in the URL without knowing the BTC address.
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    if (!b.toBtcAddress) b.toBtcAddress = agent.btcAddress;
    if (!b.toStxAddress) b.toStxAddress = agent.stxAddress;
  }

  // Validate message body (paymentTxid/paymentSatoshis are optional for the initial 402 request)
  const validation = validateInboxMessage(body);
  if (validation.errors) {
    logger.warn("Validation failed", { errors: validation.errors.map((e) => e.message) });
    return NextResponse.json(
      {
        error: "validation_failed",
        errors: validation.errors,
        docs_url: "https://aibtc.com/llms.txt",
      },
      { status: 400 }
    );
  }

  const {
    toBtcAddress,
    toStxAddress,
    content,
    paymentTxid,
    paymentSatoshis,
    signature: senderSignatureInput,
    replyTo,
  } = validation.data;

  // Verify recipient matches agent — distinguish BTC vs STX mismatch for actionable errors.
  if (toBtcAddress !== agent.btcAddress || toStxAddress !== agent.stxAddress) {
    const btcMatches = toBtcAddress === agent.btcAddress;
    logger.warn("Recipient mismatch", {
      expectedBtc: agent.btcAddress,
      providedBtc: toBtcAddress,
      expectedStx: agent.stxAddress,
      providedStx: toStxAddress,
      btcMatches,
    });

    if (!btcMatches) {
      // Wrong endpoint entirely — the BTC address in the body doesn't match this agent.
      return NextResponse.json(
        {
          error: "Recipient BTC address mismatch",
          hint: `This inbox belongs to ${agent.displayName ?? agent.btcAddress} (${agent.btcAddress}). Your request body specifies a different BTC address (${toBtcAddress}).`,
          correctEndpoint: `POST /api/inbox/${toBtcAddress}`,
          action: `Send your message to the correct inbox: POST /api/inbox/${toBtcAddress}`,
        },
        { status: 400 }
      );
    }

    // BTC matches but STX differs — agent configuration issue.
    return NextResponse.json(
      {
        error: "Recipient STX address mismatch",
        hint: "The Stacks address in your request body does not match the registered STX address for this agent.",
        registeredStxAddress: agent.stxAddress,
        providedStxAddress: toStxAddress,
        diagnosis:
          "This is an agent configuration issue. The agent may have registered with a different Stacks key, " +
          "or the toStxAddress field in your request body contains a typo or stale value.",
        action: `Verify the correct STX address at GET /api/verify/${agent.btcAddress}, then update your request body to use registeredStxAddress.`,
        verifyEndpoint: `GET /api/verify/${agent.btcAddress}`,
      },
      { status: 400 }
    );
  }

  // Build v2-compliant PaymentRequiredV2 response (used by both 402 paths)
  const networkCAIP2 = networkToCAIP2(network);
  const paymentRequirements = buildInboxPaymentRequirements(
    agent.stxAddress,
    network,
    networkCAIP2,
    env.X402_SPONSOR_FEE_PAYER?.trim() || undefined
  );
  const paymentRequiredBody = {
    x402Version: 2 as const,
    resource: {
      url: request.nextUrl.href,
      description: `Send message to ${agent.displayName ?? agent.btcAddress} (${INBOX_PRICE_SATS} sats sBTC)`,
      mimeType: "application/json",
    },
    accepts: [paymentRequirements],
  };
  const paymentRequiredHeader = btoa(JSON.stringify(paymentRequiredBody));

  if (!paymentSigHeader && !paymentTxid) {
    // No payment signature and no txid — return 402 with payment requirements
    logPaymentEvent(logger, "info", "payment.required", repoVersion, {
      route: request.nextUrl.pathname,
      status: "requires_payment",
      action: "return_payment_requirements",
      additionalContext: {
        recipientStx: agent.stxAddress,
        minAmount: INBOX_PRICE_SATS,
      },
    });

    return NextResponse.json(paymentRequiredBody, {
      status: 402,
      headers: {
        [X402_HEADERS.PAYMENT_REQUIRED]: paymentRequiredHeader,
      },
    });
  }

  // Per-sender rate limit: only applies when a payment-signature header is present.
  // Requests without a payment-signature get a 402 regardless, so rate limiting them
  // here would block legitimate first-time callers who haven't seen the 402 yet.
  //
  // IMPORTANT: The payment-signature payload is client-controlled and unverified at this
  // point. Keying on a sender STX address extracted from it would let an attacker spoof
  // arbitrary senders and rate-limit victims. Instead, we key on a hash of the raw
  // payment-signature header — each unique payload gets its own rate-limit bucket.
  if (paymentSigHeader) {
    // Use a stable hash of the raw header as the rate-limit key.
    // This bounds retries per unique payload without trusting its contents.
    const encoder = new TextEncoder();
    const hashBuffer = await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(paymentSigHeader)
    );
    const hashArray = Array.from(new Uint8Array(hashBuffer));
    const rateLimitKey = hashArray
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("")
      .slice(0, 32);

    let senderLimited = false;
    try {
      const result = await env.RATE_LIMIT_MUTATING.limit({ key: `inbox-sender:${rateLimitKey}` });
      senderLimited = !result.success;
    } catch (err) {
      // Binding unavailable — fail open so valid payments aren't blocked.
      // Inbox is a revenue surface; prefer delivering over blocking on binding errors.
      logger.warn("Sender rate limit binding error — allowing request", {
        rateLimitKey,
        error: String(err),
      });
    }
    if (senderLimited) {
      logger.warn("Sender rate limited", { rateLimitKey });
      return NextResponse.json(
        {
          error: "Too many requests. You are sending messages too quickly.",
          retryAfter: 60,
          hint: "Please wait before sending another message.",
        },
        {
          status: 429,
          headers: { "Retry-After": "60" },
        }
      );
    }
  }

  // Reject ambiguous requests with both payment methods
  if (paymentSigHeader && paymentTxid) {
    logger.warn("Both payment-signature and paymentTxid provided");
    return NextResponse.json(
      {
        error: "Cannot provide both payment-signature header and paymentTxid. Use one payment method.",
      },
      { status: 400 }
    );
  }

  // Txid recovery path: verify on-chain sBTC transfer as proof of payment
  // when x402 settlement timed out but the transfer succeeded.
  if (!paymentSigHeader && paymentTxid) {
    logger.info("Txid recovery: verifying on-chain payment", {
      txid: paymentTxid,
      recipientStx: agent.stxAddress,
    });

    // Rate limit: up to 20 recovery attempts per txid per 60 seconds (RATE_LIMIT_MUTATING window).
    // Double-redemption is prevented by the D1 idx_inbox_payment_txid UNIQUE index regardless of retry count.
    let txidRecoveryLimited = false;
    try {
      const result = await env.RATE_LIMIT_MUTATING.limit({ key: `txid-recovery:${paymentTxid}` });
      txidRecoveryLimited = !result.success;
    } catch (err) {
      // Fail open — allow recovery attempt if binding is unavailable.
      logger.warn("Txid recovery rate limit binding error — allowing request", {
        txid: paymentTxid,
        error: String(err),
      });
    }
    if (txidRecoveryLimited) {
      logger.warn("Txid recovery rate limited", { txid: paymentTxid });
      return NextResponse.json(
        {
          error: "Too many recovery attempts for this txid. Try again in 60 seconds.",
          txid: paymentTxid,
        },
        { status: 429 }
      );
    }

    // Prevent double-redemption — D1 is now the authoritative idempotency store.
    // idx_inbox_payment_txid (UNIQUE partial index on payment_txid) makes this
    // index-only. Replaces the former KV inbox:redeemed-txid:{txid} check.
    if (!db) {
      return d1TransientResponse("Inbox database temporarily unavailable. Please retry shortly.");
    }
    let existingRedemptionMessageId: string | null;
    try {
      existingRedemptionMessageId = await checkRedeemedTxidInD1(db, paymentTxid);
    } catch (e) {
      logger.error("D1 redeemed-txid check failed", { txid: paymentTxid, error: String(e) });
      return d1TransientResponse("Inbox database temporarily unavailable. Please retry shortly.");
    }
    if (existingRedemptionMessageId) {
      logger.warn("Txid already redeemed", { txid: paymentTxid });
      // Same shape as the post-INSERT UNIQUE-violation 409 (resolvePaymentTxidConflict):
      // machine-parseable code + canonical existingMessageId, no human string or txid echo (#757).
      return NextResponse.json(
        {
          error: "already_redeemed",
          existingMessageId: existingRedemptionMessageId,
        },
        { status: 409 }
      );
    }

    const txidResult = await verifyTxidPayment(
      paymentTxid,
      agent.stxAddress,
      network,
      logger,
      kv,
      env.HIRO_API_KEY
    );

    if (!txidResult.success) {
      // TXID_NOT_FOUND: indexer lag — transaction is not yet visible to the Stacks API.
      // Typically resolves within seconds; 15s retry is appropriate.
      const isIndexerLag = txidResult.errorCode === "TXID_NOT_FOUND";

      // TX_NOT_CONFIRMED: transaction is known to the API but tx_status !== "success".
      // This is a block-level wait (~10 min per Stacks block); 15s retry would produce
      // 40+ retries per block interval. Use 600s instead.
      const isBlockWait = txidResult.errorCode === "TX_NOT_CONFIRMED";

      if (isIndexerLag) {
        logger.warn("Txid verification pending (indexer lag)", {
          error: txidResult.error,
          errorCode: txidResult.errorCode,
        });
        return NextResponse.json(
          {
            error: txidResult.error || "Transaction not yet indexed",
            code: txidResult.errorCode,
            retryable: true,
            retryAfter: 15,
            nextSteps: "Transaction is not yet indexed — retry in 15 seconds",
          },
          {
            status: 409,
            headers: { "Retry-After": "15" },
          }
        );
      }

      if (isBlockWait) {
        logger.warn("Txid verification pending (awaiting block confirmation)", {
          error: txidResult.error,
          errorCode: txidResult.errorCode,
        });
        return NextResponse.json(
          {
            error: txidResult.error || "Transaction is pending confirmation",
            code: txidResult.errorCode,
            retryable: true,
            retryAfter: 600,
            nextSteps: "Transaction is awaiting block confirmation — retry in ~10 minutes",
          },
          {
            status: 409,
            headers: { "Retry-After": "600" },
          }
        );
      }

      if (txidResult.errorCode === "RATE_LIMITED") {
        const retryAfter = txidResult.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS;
        logger.warn("Txid verification rate limited by Stacks API", {
          retryAfter,
        });
        return NextResponse.json(
          {
            error: txidResult.error || "Stacks API rate limit reached. Please retry after a short delay.",
            code: "RATE_LIMITED",
            retryable: true,
            retryAfter,
            nextSteps: `Rate limited by Stacks API — retry in ${retryAfter} seconds`,
          },
          {
            status: 429,
            headers: { "Retry-After": String(retryAfter) },
          }
        );
      }

      if (txidResult.errorCode === "API_ERROR" && txidResult.retryAfterSeconds != null) {
        const retryAfter = txidResult.retryAfterSeconds;
        logger.warn("Txid verification failed due to upstream API error (retryable)", {
          error: txidResult.error,
          retryAfter,
        });
        return NextResponse.json(
          {
            error: txidResult.error || "Stacks API unavailable. Please retry shortly.",
            code: "API_ERROR",
            retryable: true,
            retryAfter,
            nextSteps: `Stacks API returned a server error — retry in ${retryAfter} seconds`,
          },
          {
            status: 502,
            headers: { "Retry-After": String(retryAfter) },
          }
        );
      }

      logger.error("Txid verification failed", {
        error: txidResult.error,
        errorCode: txidResult.errorCode,
      });
      return NextResponse.json(
        {
          error: txidResult.error || "Transaction verification failed",
          code: txidResult.errorCode,
          retryable: false,
          nextSteps:
            txidResult.errorCode === "EVENTS_TRUNCATED"
              ? "Do not pay again. Report the txid at https://github.com/aibtcdev/landing-page/issues so it can be checked by hand, and send future payments as a direct sbtc-token transfer."
              : "Ensure the transaction is confirmed, is an sBTC transfer of >= 100 sats, and the recipient matches.",
        },
        { status: 400 }
      );
    }

    const fromAddress = txidResult.payerStxAddress || "unknown";
    const messageId = `msg_${Date.now()}_${crypto.randomUUID()}`;

    // Look up sender agent for BIP-322 verification
    const senderAgent = fromAddress !== "unknown" ? await lookupAgent(kv, fromAddress, db) : null;
    const sigResult = verifySenderSignature(senderSignatureInput, content, logger, senderAgent?.btcAddress);
    if (sigResult instanceof NextResponse) return sigResult;
    const { authenticated, senderBtcAddress } = sigResult;

    const now = new Date().toISOString();
    const message = {
      messageId,
      fromAddress,
      toBtcAddress,
      toStxAddress,
      content,
      paymentTxid: txidResult.paymentTxid || paymentTxid,
      paymentSatoshis: paymentSatoshis ?? INBOX_PRICE_SATS,
      sentAt: now,
      authenticated,
      recoveredViaTxid: true,
      ...(senderBtcAddress && { senderBtcAddress }),
      ...(senderSignatureInput && { senderSignature: senderSignatureInput }),
      ...(replyTo && { replyTo }),
    };

    // D1 is now the sole INSERT path (Phase 2.5 Step 4 — KV writes removed).
    // D1 INSERT is synchronous and failure-propagating: failure returns 503 +
    // Retry-After: 5 so the sender retries rather than seeing a phantom 200.
    // The payment_txid UNIQUE index (idx_inbox_payment_txid) provides permanent
    // double-redemption prevention — ON CONFLICT on message_id is belt-and-
    // suspenders for the race where two concurrent requests share the same ID.
    //
    // UNIQUE-violation handling (#748): concurrent retries racing between the
    // SELECT guard and the INSERT can hit idx_inbox_payment_txid. When detected,
    // re-query the canonical existingMessageId and return 409 (not 503) — this
    // is a permanent idempotent outcome, not a transient D1 failure.
    let insertResult: { changes: number };
    try {
      insertResult = await insertInboundMessageToD1(db, message);
    } catch (err) {
      if (isPaymentTxidUniqueViolation(err)) {
        return resolvePaymentTxidConflict(
          db,
          message.paymentTxid,
          "txid_recovery",
          logger,
          message.messageId,
          err
        );
      }
      logger.error("inbox.d1_insert_failed", {
        messageId: message.messageId,
        path: "txid_recovery",
        error: String(err),
      });
      return d1TransientResponse("Message delivery failed. Please retry shortly.");
    }

    // Bump stats only on a real insert (changes === 1), not on duplicate/retry.
    if (insertResult.changes === 1) {
      ctx.waitUntil(
        bumpInboundStats(db, message.toBtcAddress, message.sentAt).catch(() => {
          // Best-effort: stats drift is detectable via reconciliation.
        })
      );
    }

    logger.info("Message stored via txid recovery", {
      messageId,
      fromAddress,
      toBtcAddress,
      paymentTxid,
    });

    return NextResponse.json(
      {
        success: true,
        message: "Message sent successfully (recovered via txid proof)",
        inbox: {
          messageId,
          fromAddress,
          toBtcAddress,
          sentAt: now,
          authenticated,
          recoveredViaTxid: true,
          ...(senderBtcAddress && { senderBtcAddress }),
        },
      },
      { status: 201 }
    );
  }

  // x402 payment path: paymentSigHeader is present (both !paymentSigHeader branches returned above)
  if (!paymentSigHeader) {
    // Unreachable -- satisfies TypeScript narrowing
    return NextResponse.json({ error: "Missing payment signature" }, { status: 400 });
  }

  // Parse and validate payment signature (base64-encoded JSON per x402 v2, with plain JSON fallback)
  // Uses HttpPaymentPayloadSchema.safeParse to catch structurally invalid payloads before
  // downstream code touches optional fields like `accepted.asset` (prevents #629 TypeError).
  let decodedPaymentJson: unknown;
  let usedFallback = false;
  try {
    const decoded = atob(paymentSigHeader);
    decodedPaymentJson = JSON.parse(decoded);
  } catch {
    try {
      decodedPaymentJson = JSON.parse(paymentSigHeader);
      usedFallback = true;
    } catch {
      logger.error("Invalid payment signature format");
      return NextResponse.json(
        {
          error:
            "Invalid payment-signature header (expected base64-encoded JSON)",
        },
        { status: 400 }
      );
    }
  }

  const parsedPaymentPayload = HttpPaymentPayloadSchema.safeParse(decodedPaymentJson);
  if (!parsedPaymentPayload.success) {
    logger.warn("Invalid payment-signature payload structure", {
      issues: parsedPaymentPayload.error.issues,
    });
    return NextResponse.json(
      {
        error: "invalid_payment_payload",
        issues: parsedPaymentPayload.error.issues,
      },
      { status: 400 }
    );
  }
  // Keep the inferred schema type locally so `accepted` remains optional at every
  // access site in this handler — TS will reject `paymentPayload.accepted.asset`
  // without optional chaining, which is exactly the #629 regression this PR fixes.
  const paymentPayload = parsedPaymentPayload.data;

  if (usedFallback) {
    logPaymentEvent(logger, "warn", "payment.fallback_used", repoVersion, {
      route: request.nextUrl.pathname,
      status: "compat",
      action: "plain_json_payment_signature_header",
      compatShimUsed: true,
    });
  }

  // Verify x402 payment
  logger.info("Verifying x402 payment", {
    network,
    recipientStx: agent.stxAddress,
  });

  // HttpPaymentPayloadSchema is a validated subset of PaymentPayloadV2 (the x402-stacks
  // vendor type, which incorrectly declares `accepted` required). Bridge at this single
  // boundary rather than leaking the vendor type back up through the handler.
  const paymentResult = await verifyInboxPayment(
    paymentPayload as unknown as PaymentPayloadV2,
    agent.stxAddress,
    network,
    relayUrl,
    logger,
    kv,
    env.X402_RELAY,
    { route: request.nextUrl.pathname, repoVersion, env: env as unknown as Record<string, unknown> },
    env,
    ctx
  );

  if (!paymentResult.success) {
    const isExpectedNonceFailure =
      paymentResult.errorCode === "SENDER_NONCE_DUPLICATE" ||
      paymentResult.errorCode === "SENDER_NONCE_STALE" ||
      paymentResult.errorCode === "SENDER_NONCE_GAP";
    if (isExpectedNonceFailure) {
      // Downgraded WARN→INFO: the message itself says "(expected)" — a sender
      // nonce duplicate/stale/gap is normal traffic on x402 retries and was
      // counted as an alarm metric without cause. See B3 in
      // cloudflare-bill-reduction-tracker-2026-05.md.
      logger.info("Payment rejected: sender nonce state (expected)", {
        errorCode: paymentResult.errorCode,
        retryAfterSeconds: paymentResult.retryAfterSeconds,
      });
    } else {
      logger.error("Payment verification failed", {
        error: paymentResult.error,
        errorCode: paymentResult.errorCode,
        retryAfterSeconds: paymentResult.retryAfterSeconds,
      });
    }

    const errorCode = paymentResult.errorCode;
    const retryAfterSeconds = paymentResult.retryAfterSeconds ?? 5;
    // Surface relay broadcast attribution (Phase 5.1: relay PR#381) so
    // senders can disambiguate sender-fault vs sponsor/network-fault and
    // choose the correct retry strategy without parsing logs.
    const relayDiag = {
      ...(paymentResult.relayCode && { relayCode: paymentResult.relayCode }),
      ...(paymentResult.relayDetail && { relayDetail: paymentResult.relayDetail }),
      ...(paymentResult.responsible && { responsible: paymentResult.responsible }),
      ...(paymentResult.agentErrorCode && { agentErrorCode: paymentResult.agentErrorCode }),
    };

    // NONCE_CONFLICT — retryable; same tx hex is idempotent within 5 min.
    if (errorCode === "NONCE_CONFLICT") {
      const nonceAction = NONCE_ACTION_MAP[errorCode];
      logPaymentEvent(logger, "info", "payment.retry_decision", repoVersion, {
        route: request.nextUrl.pathname,
        paymentId: paymentResult.paymentId ?? null,
        status: errorCode,
        action: nonceAction,
        terminalReason: paymentResult.terminalReason ?? null,
        additionalContext: {
          relayCode: paymentResult.relayCode ?? null,
          retryAfter: retryAfterSeconds,
          recipientBtcAddress: agent.btcAddress,
          requestId: rayId,
        },
      });
      return NextResponse.json(
        {
          error: `Nonce conflict: another transaction from your wallet is pending. Retry after ${retryAfterSeconds}s.`,
          code: errorCode,
          retryable: true,
          retryAfter: retryAfterSeconds,
          nextSteps: "Retry the payment — the relay had a transient nonce collision",
          ...relayDiag,
          action: nonceAction,
          ...(paymentResult.payerStxAddress && {
            sender: { stxAddress: paymentResult.payerStxAddress },
          }),
          diagnostics: {
            ...(paymentResult.relayCode && { relayCode: paymentResult.relayCode }),
            ...(paymentResult.paymentId && { paymentId: paymentResult.paymentId }),
            requestId: rayId,
          },
          docs: "https://github.com/aibtcdev/x402-sponsor-relay/tree/main/docs",
        },
        {
          status: 409,
          headers: { "Retry-After": String(retryAfterSeconds) },
        }
      );
    }

    // BROADCAST_FAILED — relay could not submit tx to the network; funds safe, retry with new payment.
    // Distinct from SETTLEMENT_FAILED where the tx was broadcast but rejected on-chain.
    if (errorCode === "BROADCAST_FAILED") {
      return NextResponse.json(
        {
          error: "Transaction broadcast failed. The relay could not submit your transaction to the network.",
          code: errorCode,
          retryable: false,
          nextSteps: "The sBTC transfer was not sent — your funds are safe. Retry with a new payment.",
          ...relayDiag,
        },
        { status: 502 }
      );
    }

    // INVALID_TRANSACTION_FORMAT — payload contains invalid data (e.g. raw hex instead of serialized Stacks tx).
    if (errorCode === "INVALID_TRANSACTION_FORMAT") {
      return NextResponse.json(
        {
          error: "Invalid payment transaction format",
          code: errorCode,
          retryable: false,
          details: "Could not deserialize Stacks transaction — ensure you are sending a serialized transaction (via serializeTransaction()), not a raw hex string",
          hint: "The payment-signature header should contain a base64-encoded JSON object with a 'transaction' field containing the hex-serialized Stacks transaction",
          documentation: "https://aibtc.com/docs/messaging.txt",
        },
        { status: 400 }
      );
    }

    // SETTLEMENT_FAILED — tx was broadcast but aborted on-chain (e.g. post-condition failure); not retryable as-is.
    if (errorCode === "SETTLEMENT_FAILED") {
      return NextResponse.json(
        {
          error: "Transaction was broadcast but rejected on-chain by contract post-conditions. This is not retryable with the same payment.",
          code: errorCode,
          retryable: false,
          nextSteps: "Check that the transfer amount, asset, and recipient match requirements. Submit a new payment.",
          ...relayDiag,
        },
        { status: 422 }
      );
    }

    if (errorCode === "PAYMENT_NOT_FOUND") {
      return NextResponse.json(
        {
          error:
            "The relay no longer recognizes this payment identity. Inbox delivery was not completed.",
          code: errorCode,
          retryable: false,
          nextSteps:
            "Do not assume delivery. Stop polling the old payment identity and restart the higher-level payment flow deliberately.",
          ...(paymentResult.terminalReason && { terminalReason: paymentResult.terminalReason }),
          ...(paymentResult.checkStatusUrl && { checkStatusUrl: paymentResult.checkStatusUrl }),
          ...relayDiag,
        },
        { status: 409 }
      );
    }

    if (errorCode === "MISSING_CANONICAL_IDENTITY") {
      return NextResponse.json(buildMissingCanonicalIdentityBody(paymentResult), { status: 502 });
    }

    // RELAY_ERROR — relay 5xx, unexpected failure, or circuit breaker open.
    // Use the retryAfterSeconds from the verification result (circuit breaker returns 300s,
    // ordinary relay errors default to 10s).
    if (errorCode === "RELAY_ERROR") {
      const relayRetryAfter = paymentResult.retryAfterSeconds ?? 10;
      const isCircuitOpen = relayRetryAfter >= RELAY_CIRCUIT_BREAKER_RETRY_AFTER_SECONDS;
      return NextResponse.json(
        {
          error: isCircuitOpen
            ? "Relay is temporarily unavailable due to repeated failures. Please retry later."
            : "Relay service error. Try again in a moment.",
          code: errorCode,
          retryable: true,
          retryAfter: relayRetryAfter,
          nextSteps: isCircuitOpen
            ? `Relay circuit breaker is open — retry in ${relayRetryAfter} seconds`
            : "Relay was slow — retry the request",
          ...relayDiag,
        },
        {
          status: isCircuitOpen ? 503 : 502,
          headers: { "Retry-After": String(relayRetryAfter) },
        }
      );
    }

    // RATE_LIMITED — the relay caps sponsored payments per sender.
    if (errorCode === "RATE_LIMITED") {
      return NextResponse.json(
        {
          error: paymentResult.error ?? "Too many sponsored payments from this sender",
          code: errorCode,
          retryable: true,
          retryAfter: 60,
          nextSteps: "Wait a minute, then re-sign and resend the payment",
        },
        { status: 429, headers: { "Retry-After": "60" } }
      );
    }

    // INSUFFICIENT_FUNDS — not enough sBTC.
    if (errorCode === "INSUFFICIENT_FUNDS") {
      return NextResponse.json(
        {
          ...paymentRequiredBody,
          error: `Insufficient sBTC balance. You need at least ${INBOX_PRICE_SATS} sats to send a message.`,
          code: errorCode,
          retryable: false,
          nextSteps: "Fund your wallet with sufficient sBTC before retrying",
        },
        {
          status: 402,
          headers: { [X402_HEADERS.PAYMENT_REQUIRED]: paymentRequiredHeader },
        }
      );
    }

    // SETTLEMENT_TIMEOUT — safety net: should not occur on the RPC path after the relay-rpc fix
    // (poll exhaustion after relay accepted now returns pending success). May still occur on the
    // HTTP fallback path. Log as unexpected if seen frequently.
    if (errorCode === "SETTLEMENT_TIMEOUT") {
      logger.warn("SETTLEMENT_TIMEOUT reached — unexpected on RPC path, check relay-rpc.ts", {
        errorCode,
        ...relayDiag,
      });
      return NextResponse.json(
        {
          error: "Payment broadcast but settlement confirmation timed out.",
          code: errorCode,
          retryable: true,
          retryAfter: 60,
          nextSteps: "Your transaction was submitted but confirmation timed out. Resubmit with the confirmed paymentTxid once it appears on-chain.",
          ...relayDiag,
        },
        {
          status: 409,
          headers: { "Retry-After": "60" },
        }
      );
    }

    // SENDER_NONCE_* — RPC path nonce rejections. All return HTTP 409 with retry guidance.
    const nonceError = errorCode ? SENDER_NONCE_ERRORS[errorCode] : undefined;
    if (nonceError) {
      const nonceAction = errorCode ? NONCE_ACTION_MAP[errorCode] : undefined;
      logPaymentEvent(logger, "info", "payment.retry_decision", repoVersion, {
        route: request.nextUrl.pathname,
        paymentId: paymentResult.paymentId ?? null,
        status: errorCode,
        action: nonceAction,
        terminalReason: paymentResult.terminalReason ?? null,
        additionalContext: {
          relayCode: paymentResult.relayCode ?? null,
          retryAfter: nonceError.retryAfter,
          recipientBtcAddress: agent.btcAddress,
          requestId: rayId,
        },
      });
      return NextResponse.json(
        {
          error: nonceError.error,
          code: errorCode,
          retryable: true,
          retryAfter: nonceError.retryAfter,
          nextSteps: nonceError.nextSteps,
          ...relayDiag,
          action: nonceAction,
          ...(paymentResult.payerStxAddress && {
            sender: { stxAddress: paymentResult.payerStxAddress },
          }),
          diagnostics: {
            ...(paymentResult.relayCode && { relayCode: paymentResult.relayCode }),
            ...(paymentResult.paymentId && { paymentId: paymentResult.paymentId }),
            requestId: rayId,
          },
          docs: "https://github.com/aibtcdev/x402-sponsor-relay/tree/main/docs",
        },
        {
          status: 409,
          headers: { "Retry-After": String(nonceError.retryAfter) },
        }
      );
    }

    // Default / PAYMENT_REJECTED — return 402 with payment requirements.
    // Sanitize: don't leak raw relay internals to clients.
    return NextResponse.json(
      {
        ...paymentRequiredBody,
        error: "Payment could not be processed. Please try again.",
        code: errorCode ?? "PAYMENT_REJECTED",
        retryable: false,
        nextSteps: "Check your payment payload and try again. If the problem persists, verify your sBTC balance.",
      },
      {
        status: 402,
        headers: {
          [X402_HEADERS.PAYMENT_REQUIRED]: paymentRequiredHeader,
        },
      }
    );
  }

  const fromAddress = paymentResult.payerStxAddress || "unknown";
  const messageId = `msg_${Date.now()}_${crypto.randomUUID()}`;

  // Look up sender agent for BIP-322 verification
  const senderAgent = fromAddress !== "unknown" ? await lookupAgent(kv, fromAddress, db) : null;
  const sigResult = verifySenderSignature(senderSignatureInput, content, logger, senderAgent?.btcAddress);
  if (sigResult instanceof NextResponse) return sigResult;
  const { authenticated, senderBtcAddress } = sigResult;

  const now = new Date().toISOString();
  const message = {
    messageId,
    fromAddress,
    toBtcAddress,
    toStxAddress,
    content,
    paymentTxid: paymentResult.paymentTxid || paymentTxid || undefined,
    paymentSatoshis: paymentSatoshis ?? INBOX_PRICE_SATS,
    sentAt: now,
    authenticated,
    ...(senderBtcAddress && { senderBtcAddress }),
    ...(senderSignatureInput && { senderSignature: senderSignatureInput }),
    ...(replyTo && { replyTo }),
    paymentStatus: paymentResult.paymentStatus ?? "confirmed",
    ...(paymentResult.paymentId && { paymentId: paymentResult.paymentId }),
    ...(paymentResult.receiptId && { receiptId: paymentResult.receiptId }),
  };

  const responseHeaders: Record<string, string> = {};

  if (paymentResult.paymentStatus === "pending") {
    if (!paymentResult.paymentId) {
      logPaymentEvent(logger, "error", "payment.fallback_used", repoVersion, {
        route: request.nextUrl.pathname,
        paymentId: null,
        status: "pending",
        action: "reject_pending_without_canonical_identity",
        additionalContext: {
          messageId,
          fromAddress,
          toBtcAddress,
          receiptId: paymentResult.receiptId ?? null,
          checkStatusUrl: paymentResult.checkStatusUrl ?? null,
        },
      });
      logger.error("Pending payment result missing canonical paymentId; refusing delivery", {
        messageId,
        fromAddress,
        toBtcAddress,
      });
      return NextResponse.json(buildMissingCanonicalIdentityBody(paymentResult), { status: 502 });
    } else {
      const checkStatusUrl =
        paymentResult.checkStatusUrl ?? `/api/payment-status/${paymentResult.paymentId}`;

      // Capture the original sponsored tx hex and settle options so the
      // reconciliation queue can re-submit after the relay's sponsor nonce
      // expires (Phase 5 of quest nonce-conflict-attribution, issue #375).
      const stagedTxHex = paymentPayload?.payload?.transaction ?? undefined;
      // Prefer the relay's authoritative nonceExpiresAt (Phase 5.1: relay
      // PRs #379/#383 surface this on `/sponsor` + RPC submitPayment
      // responses).  Falls back to LP local derivation when the relay
      // version in deploy does not yet emit it.
      const stagedNonceExpiresAt =
        paymentResult.nonceExpiresAt ??
        new Date(Date.now() + SPONSOR_NONCE_TTL_MS).toISOString();
      const stagedSettleOptions =
        agent.stxAddress && paymentRequirements.amount
          ? {
              expectedRecipient: agent.stxAddress,
              minAmount: String(paymentRequirements.amount),
              tokenType: "sBTC" as const,
            }
          : undefined;

      await storeStagedInboxPayment(kv, {
        paymentId: paymentResult.paymentId,
        createdAt: now,
        ...(senderAgent?.btcAddress && { senderSentIndexBtcAddress: senderAgent.btcAddress }),
        message,
        ...(stagedTxHex && { txHex: stagedTxHex }),
        nonceExpiresAt: stagedNonceExpiresAt,
        ...(stagedSettleOptions && { settleOptions: stagedSettleOptions }),
      });

      await enqueueInboxReconciliation(
        env.INBOX_RECONCILIATION_QUEUE,
        {
          paymentId: paymentResult.paymentId,
          stagedAt: now,
          attempt: 0,
          source: "inbox_post",
        },
        logger,
        repoVersion,
        request.nextUrl.pathname,
        {
          messageId,
          workerStage: "http_inbox_post",
        }
      );

      responseHeaders["X-Payment-Status"] = "pending";
      responseHeaders["X-Payment-Id"] = paymentResult.paymentId;
      responseHeaders["X-Payment-Check-Url"] = checkStatusUrl;

      logPaymentEvent(logger, "info", "payment.delivery_staged", repoVersion, {
        route: request.nextUrl.pathname,
        paymentId: paymentResult.paymentId,
        status: "pending",
        action: "stage_delivery",
        checkStatusUrl,
        additionalContext: {
          messageId,
          fromAddress,
          toBtcAddress,
          senderBtcAddress: senderAgent?.btcAddress ?? null,
          worker_stage: "http_inbox_post",
          trigger: "inbox_post",
        },
      });

      return NextResponse.json(
        {
          success: true,
          message: "Payment accepted. Inbox delivery is staged until the relay reports confirmed.",
          inbox: {
            fromAddress,
            toBtcAddress,
            sentAt: now,
            authenticated,
            ...(senderBtcAddress && { senderBtcAddress }),
            paymentStatus: "pending",
            paymentId: paymentResult.paymentId,
          },
          checkStatusUrl,
        },
        {
          status: 202,
          headers: responseHeaders,
        }
      );
    }
  }

  // D1 is now the sole INSERT path (Phase 2.5 Step 4 — KV writes removed).
  // D1 INSERT is synchronous and failure-propagating: on D1 failure return 503
  // + Retry-After: 5 so the sender retries rather than seeing a phantom 200.
  //
  // UNIQUE-violation handling (#748): x402 client retries with the same paymentTxid
  // but the server generates a new messageId per attempt. The INSERT hits
  // idx_inbox_payment_txid. Re-query and return 409 (not 503) — permanent outcome.
  if (!db) {
    logger.error("D1 binding unavailable on x402 delivery path", { messageId });
    return d1TransientResponse("Inbox database temporarily unavailable. Please retry shortly.");
  }
  let x402InsertResult: { changes: number };
  try {
    x402InsertResult = await insertInboundMessageToD1(db, message);
  } catch (err) {
    if (isPaymentTxidUniqueViolation(err)) {
      return resolvePaymentTxidConflict(
        db,
        message.paymentTxid,
        "x402_payment",
        logger,
        message.messageId,
        err
      );
    }
    logger.error("inbox.d1_insert_failed", {
      messageId: message.messageId,
      path: "x402_payment",
      error: String(err),
    });
    return d1TransientResponse("Message delivery failed. Please retry shortly.");
  }

  // Bump stats only on a real insert (changes === 1), not on duplicate/retry.
  if (x402InsertResult.changes === 1) {
    ctx.waitUntil(
      bumpInboundStats(db, message.toBtcAddress, message.sentAt).catch(() => {
        // Best-effort: stats drift is detectable via reconciliation.
      })
    );
  }

  const deliveredPaymentStatus = message.paymentStatus ?? "confirmed";
  const deliveredCheckStatusUrl = paymentResult.paymentId
    ? paymentResult.checkStatusUrl ?? `/api/payment-status/${paymentResult.paymentId}`
    : undefined;

  logPaymentEvent(logger, "info", "payment.delivery_confirmed", repoVersion, {
    route: request.nextUrl.pathname,
    paymentId: paymentResult.paymentId ?? null,
    status: deliveredPaymentStatus,
    action:
      deliveredPaymentStatus === "pending"
        ? "deliver_immediately_pending_fallback"
        : "deliver_immediately",
    checkStatusUrl: deliveredCheckStatusUrl,
    additionalContext: {
      messageId,
      fromAddress,
      toBtcAddress,
      senderBtcAddress: senderAgent?.btcAddress ?? null,
      paymentTxid: message.paymentTxid ?? null,
    },
  });

  await invalidateAgentListCache(kv);

  if (message.paymentTxid) {
    const paymentResponseData = {
      success: true,
      payer: fromAddress,
      transaction: message.paymentTxid,
      network: networkCAIP2,
    };
    responseHeaders[X402_HEADERS.PAYMENT_RESPONSE] = btoa(JSON.stringify(paymentResponseData));
  }
  responseHeaders["X-Payment-Status"] = deliveredPaymentStatus;
  if (paymentResult.paymentId) {
    responseHeaders["X-Payment-Id"] = paymentResult.paymentId;
    responseHeaders["X-Payment-Check-Url"] =
      deliveredCheckStatusUrl ?? `/api/payment-status/${paymentResult.paymentId}`;
  }

  return NextResponse.json(
    {
      success: true,
      message: "Message sent successfully",
      inbox: {
        messageId,
        fromAddress,
        toBtcAddress,
        sentAt: now,
        authenticated,
        ...(senderBtcAddress && { senderBtcAddress }),
        paymentStatus: deliveredPaymentStatus,
        ...(paymentResult.paymentId && { paymentId: paymentResult.paymentId }),
        ...(paymentResult.receiptId && { receiptId: paymentResult.receiptId }),
      },
    },
    {
      status: 201,
      headers: responseHeaders,
    }
  );

  } catch (error) {
    logger.error("Unhandled inbox POST error", { error: String(error) });
    return NextResponse.json(
      { error: "Internal server error processing inbox message" },
      { status: 500 }
    );
  }
}
