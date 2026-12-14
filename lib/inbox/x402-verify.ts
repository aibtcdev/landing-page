/**
 * x402 Payment Verification for Inbox Messages
 *
 * Verifies sBTC payments sent directly to recipient agents via x402 protocol.
 * Handles both sponsored and non-sponsored transactions.
 *
 * Key difference from x402-api middleware:
 * - Dynamic payTo: recipient agent's STX address (not a single platform address)
 * - Next.js-compatible: no Hono middleware, direct function calls
 * - sBTC-only: rejects STX and USDCx payments
 */

import {
  X402PaymentVerifier,
  networkToCAIP2,
  X402_ERROR_CODES,
} from "x402-stacks";
import type {
  PaymentPayloadV2,
  SettlementResponseV2,
  PaymentRequirementsV2,
} from "x402-stacks";
import { deserializeTransaction, AuthType, StacksWireType, addressToString, addressHashModeToVersion, type StacksTransactionWire } from "@stacks/transactions";
import {
  buildInboxPaymentRequirements,
  getSBTCAsset,
  DEFAULT_RELAY_URL,
} from "./x402-config";
import {
  getPaymentRepoVersion,
  logPaymentEvent,
} from "./payment-logging";
import {
  INBOX_PRICE_SATS,
  RELAY_SETTLE_TIMEOUT_MS,
  SBTC_CONTRACTS,
  RELAY_CIRCUIT_BREAKER_RETRY_AFTER_SECONDS,
  PAYMENT_FAILURE_CACHE_TTL_SECONDS,
  CACHEABLE_PAYMENT_FAILURE_CODES,
} from "./constants";
import { getCachedPaymentFailure, cachePaymentFailure } from "./payment-cache";
import type { RelayPaymentStatus } from "./types";
import {
  checkCircuitBreaker,
  recordRelayFailure,
  resetCircuitBreaker,
} from "./circuit-breaker";
import type { RelayRPC } from "./relay-rpc";
import { mapRPCErrorCode } from "./relay-rpc";
import type { Logger } from "../logging";
import { stacksApiFetch, buildHiroHeaders, DEFAULT_RETRY_AFTER_SECONDS } from "../stacks-api-fetch";
import { fetchStacksTx, normalizeTxid, type HiroClient, type HiroFailure, type StacksTx } from "../hiro/transactions";
import {
  TX_EVENT_MAX,
  TX_EVENT_PAGE_FETCH_CONFIG,
  boundTxEventsGap,
  loadTxEvents,
  type TxEvent,
  type TxEventsProgress,
} from "../hiro/tx-events";
import { getCachedTransaction, setCachedTransaction } from "../identity/kv-cache";
import { STACKS_API_BASE, STACKS_API_TESTNET_BASE } from "../identity/constants";
import type { TerminalReason } from "@aibtc/tx-schemas/terminal-reasons";

const NOOP_LOGGER: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
};

/**
 * A confirmed tx as cached under `cache:tx:{txid}`, with the events read so
 * far. `schema` tells it apart from entries written in an older shape, which
 * are read as a miss (they expire within TX_CACHE_TTL).
 */
interface CachedTx extends TxEventsProgress {
  schema: "hiro-v3";
  tx: StacksTx;
}

function readCachedTx(raw: unknown): CachedTx | null {
  const c = raw as Partial<CachedTx> | null;
  return c?.schema === "hiro-v3" && c.tx && Array.isArray(c.events) ? (c as CachedTx) : null;
}

/**
 * Typed error codes for x402 inbox payment failures.
 *
 * - NONCE_CONFLICT: wallet nonce race; same tx hex is idempotent within 5 min — retry immediately.
 * - BROADCAST_FAILED: relay could not submit tx to the network; funds safe, retry with new payment.
 * - SETTLEMENT_FAILED: tx was broadcast but aborted on-chain (e.g. post-condition failure); not retryable as-is.
 * - SETTLEMENT_TIMEOUT: relay gave up polling but tx was broadcast; recover via paymentTxid.
 * - INSUFFICIENT_FUNDS: sBTC balance too low.
 * - PAYMENT_REJECTED: relay or verifier rejected the payment (bad payload, wrong recipient, etc.).
 * - PAYMENT_NOT_FOUND: relay reported the old canonical payment identity is gone.
 * - MISSING_CANONICAL_IDENTITY: relay accepted the payment but failed to return a canonical public identity.
 * - RELAY_ERROR: relay 5xx or unexpected failure.
 * - INVALID_TRANSACTION_FORMAT: payload contains invalid data (e.g. raw hex instead of serialized Stacks tx).
 * - SENDER_NONCE_STALE: RPC path — submitted nonce is below the current account nonce (pre-enqueue rejection).
 * - SENDER_NONCE_DUPLICATE: RPC path — a transaction with this nonce is already queued (pre-enqueue rejection).
 * - SENDER_NONCE_GAP: RPC path — submitted nonce creates a gap above the current account nonce (pre-enqueue rejection).
 */
export type InboxPaymentErrorCode =
  | "NONCE_CONFLICT"
  | "BROADCAST_FAILED"
  | "SETTLEMENT_FAILED"
  | "SETTLEMENT_TIMEOUT"
  | "INSUFFICIENT_FUNDS"
  | "PAYMENT_REJECTED"
  | "PAYMENT_NOT_FOUND"
  | "MISSING_CANONICAL_IDENTITY"
  | "RELAY_ERROR"
  | "INVALID_TRANSACTION_FORMAT"
  | "SENDER_NONCE_STALE"
  | "SENDER_NONCE_DUPLICATE"
  | "SENDER_NONCE_GAP"
  | "RATE_LIMITED";

/**
 * Error codes used by the txid recovery path (verifyTxidPayment).
 * These are distinct from relay settlement errors.
 */
export type TxidPaymentErrorCode =
  | "TXID_NOT_FOUND"
  | "API_ERROR"
  | "RATE_LIMITED"
  | "TX_NOT_CONFIRMED"
  | "INVALID_TX_TYPE"
  | "NOT_SBTC_TRANSFER"
  | "INVALID_TX_ARGS"
  | "INSUFFICIENT_AMOUNT"
  | "RECIPIENT_MISMATCH"
  | "EVENTS_TRUNCATED";

/**
 * Result of x402 payment verification for inbox messages.
 */
export interface InboxPaymentVerification {
  success: boolean;
  payerStxAddress?: string;
  paymentTxid?: string;
  /** @deprecated Message IDs are now always generated server-side in the route handler. */
  messageId?: string;
  error?: string;
  errorCode?: InboxPaymentErrorCode | TxidPaymentErrorCode | (string & {});
  /** Raw error code returned by the relay, for agent diagnostics. */
  relayCode?: string;
  /** Raw error detail or message from the relay, for agent diagnostics. */
  relayDetail?: string;
  /** Canonical terminal reason from the relay when the terminal outcome is known. */
  terminalReason?: TerminalReason;
  /** Canonical polling hint from the relay when it exposes one. */
  checkStatusUrl?: string;
  settleResult?: SettlementResponseV2;
  /** Compatibility status for inbox callers: confirmed is deliverable, pending means staged only. */
  paymentStatus?: RelayPaymentStatus;
  /** Legacy relay receipt identifier from the HTTP fallback path. */
  receiptId?: string;
  /** Seconds to wait before retrying (only set for retryable errors like NONCE_CONFLICT). */
  retryAfterSeconds?: number;
  /** RPC payment ID for continued polling or log correlation. */
  paymentId?: string;
  /**
   * ISO 8601 UTC after which the relay may reclaim the sponsor nonce
   * assigned to this payment.  When set, this is the relay's authoritative
   * TTL — prefer over LP-side derivation from `SPONSOR_NONCE_TTL_MS`.
   * Source: relay PR#379 (`/sponsor` + RPC submitPayment success).
   */
  nonceExpiresAt?: string;
  /**
   * Duration in ms the sponsor nonce is valid (typically 600 000).
   * Source: relay PR#383 (`/sponsor` + RPC submitPayment success).
   */
  sponsorNonceValidForMs?: number;
  /**
   * Attribution of a broadcast failure: sender, sponsor, or network.
   * Source: relay PR#381 (broadcast error arm).
   */
  responsible?: "sender" | "sponsor" | "network";
  /**
   * Agent-facing reason code; set when `responsible === "sender"`.
   * Source: relay PR#381 (broadcast error arm).
   */
  agentErrorCode?: string;
}

/**
 * Extract a structured relay error code and retryAfter from an exception string.
 * Relay errors often embed JSON like: {"code":"BROADCAST_FAILED","retryAfter":5}
 */
function parseRelayException(error: unknown): {
  errorStr: string;
  embeddedCode: string | undefined;
  embeddedRetryAfter: number | undefined;
} {
  const errorStr = String(error);
  let embeddedCode: string | undefined;
  let embeddedRetryAfter: number | undefined;
  try {
    const jsonMatch = errorStr.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as { code?: string; retryAfter?: number };
      embeddedCode = parsed.code;
      embeddedRetryAfter = parsed.retryAfter;
    }
  } catch { /* ignore parse failure */ }
  return { errorStr, embeddedCode, embeddedRetryAfter };
}

/**
 * Build a failed InboxPaymentVerification from a relay exception.
 * Shared by both sponsored and non-sponsored settlement catch blocks.
 */
function relayExceptionResult(
  errorPrefix: string,
  error: unknown
): InboxPaymentVerification {
  const { errorStr, embeddedCode, embeddedRetryAfter } = parseRelayException(error);
  const mappedCode = mapRelayErrorCode(embeddedCode, 500);
  return {
    success: false,
    error: `${errorPrefix}: ${errorStr}`,
    errorCode: mappedCode,
    ...(embeddedCode != null && { relayCode: embeddedCode }),
    ...(errorStr && { relayDetail: errorStr }),
    ...(embeddedRetryAfter != null && { retryAfterSeconds: embeddedRetryAfter }),
  };
}

/**
 * Check whether an error is a DOMException timeout (AbortSignal.timeout() or
 * RPC service-binding timeout).  Timeouts indicate a slow relay, not a relay
 * outage, so they must NOT trip the circuit breaker.
 */
export function isRelayTimeout(error: unknown): boolean {
  return error instanceof DOMException && error.name === "TimeoutError";
}

/**
 * Shared catch-block handler for relay exceptions (RPC and HTTP paths).
 *
 * - Timeouts return SETTLEMENT_TIMEOUT without tripping the circuit breaker.
 * - All other exceptions record a circuit breaker failure and return the
 *   parsed relay error.
 */
async function handleRelayException(
  label: string,
  error: unknown,
  log: Logger,
  env: CloudflareEnv | undefined,
  ctx: { waitUntil?: (p: Promise<unknown>) => void } | undefined
): Promise<InboxPaymentVerification> {
  if (isRelayTimeout(error)) {
    log.warn(`${label} timeout (queue backpressure) — not counting as relay failure`);
    return {
      success: false,
      error: "Relay timed out (queue backpressure). Recover via paymentTxid if sBTC was broadcast.",
      errorCode: "SETTLEMENT_TIMEOUT",
    };
  }

  const result = relayExceptionResult(`${label} error`, error);
  log.error(`${label} exception`, {
    error: result.error,
    relayCode: result.relayCode,
    errorCode: result.errorCode,
  });
  if (env) {
    await recordRelayFailure(env, ctx, log);
  }
  return result;
}

/** Relay error codes that warrant a single retry with backoff (relay is idempotent within 5 min). */
const RELAY_RETRYABLE_CODES = new Set([
  "NONCE_CONFLICT",
  "CLIENT_NONCE_CONFLICT",
  "CLIENT_BAD_NONCE",
  "TOO_MUCH_CHAINING",
]);

function shouldCountRelayFailureForBreaker(errorCode: InboxPaymentErrorCode | TxidPaymentErrorCode | (string & {}) | undefined): boolean {
  return errorCode === "RELAY_ERROR" || errorCode === "MISSING_CANONICAL_IDENTITY";
}

/** Parse a relay error response body into a structured object. */
function parseRelayErrorBody(
  body: string
): { code?: string; retryable?: boolean; retryAfter?: number } {
  try {
    return JSON.parse(body);
  } catch {
    return {};
  }
}

/** Build a failed InboxPaymentVerification from a relay HTTP error response. */
function buildRelayErrorResult(
  errorBody: string,
  httpStatus: number,
  log: Logger
): InboxPaymentVerification {
  const parsed = parseRelayErrorBody(errorBody);
  const mappedCode = mapRelayErrorCode(parsed.code, httpStatus);
  log.error("Sponsor relay failed", {
    status: httpStatus,
    code: parsed.code,
    mappedCode,
    error: errorBody,
  });
  return {
    success: false,
    error: errorBody,
    errorCode: mappedCode,
    ...(parsed.code != null && { relayCode: parsed.code }),
    ...(errorBody && { relayDetail: errorBody }),
    ...(parsed.retryAfter != null && { retryAfterSeconds: parsed.retryAfter }),
  };
}

/**
 * Map a relay error code to a typed InboxPaymentErrorCode.
 * Used by both sponsored and non-sponsored settlement paths.
 */
function mapRelayErrorCode(
  relayCode: string | undefined,
  httpStatus: number
): InboxPaymentErrorCode {
  if (!relayCode) {
    return httpStatus >= 500 ? "RELAY_ERROR" : "PAYMENT_REJECTED";
  }
  if (RELAY_RETRYABLE_CODES.has(relayCode)) return "NONCE_CONFLICT";
  if (relayCode === "BROADCAST_FAILED" || relayCode === "TX_BROADCAST_ERROR") return "BROADCAST_FAILED";
  if (relayCode === "SETTLEMENT_TIMEOUT" || relayCode === "POLL_TIMEOUT") return "SETTLEMENT_TIMEOUT";
  if (relayCode === "INSUFFICIENT_FUNDS" || relayCode === "BALANCE_ERROR") return "INSUFFICIENT_FUNDS";
  if (relayCode === "SETTLEMENT_FAILED") return "SETTLEMENT_FAILED";
  if (httpStatus >= 500) return "RELAY_ERROR";
  return "PAYMENT_REJECTED";
}

/**
 * Verify x402 sBTC payment for an inbox message.
 *
 * Validates sBTC-only payment, minimum amount, and correct recipient.
 * Routes sponsored transactions through the relay; non-sponsored through
 * x402 verifier settle flow.
 */
export async function verifyInboxPayment(
  paymentPayload: PaymentPayloadV2,
  recipientStxAddress: string,
  network: "mainnet" | "testnet" = "mainnet",
  relayUrl: string = DEFAULT_RELAY_URL,
  logger?: Logger,
  kv?: KVNamespace,
  relayRPC?: RelayRPC,
  observability?: { route: string; repoVersion?: string; env?: Record<string, unknown> },
  /**
   * P4: Cloudflare env for the RATE_LIMIT_RELAY_FAILURES binding used by
   * the circuit breaker. Optional only to keep the legacy test signature
   * working; production callers (route handlers) MUST pass this — when
   * omitted, relay failures silently skip circuit-breaker accounting
   * (Copilot PR #894 feedback). The route handler at
   * `app/api/inbox/[address]/route.ts:1209` passes `env` explicitly.
   */
  cfEnv?: CloudflareEnv,
  /**
   * P4: ExecutionContext for `caches.default` writes. When omitted, the
   * circuit-breaker helpers fall back to `await put` / `await delete`
   * inline; passing a real `ctx` lets them detach via `ctx.waitUntil`
   * so the response isn't blocked on the cache mutation. Route callers
   * should always pass this in Workers; tests may omit.
   */
  cfCtx?: { waitUntil?: (p: Promise<unknown>) => void }
): Promise<InboxPaymentVerification> {
  const log = logger || NOOP_LOGGER;
  const repoVersion =
    observability?.repoVersion ?? getPaymentRepoVersion(observability?.env);

  const emitPaymentEvent = (
    level: "debug" | "info" | "warn" | "error",
    event:
      | "payment.accepted"
      | "payment.retry_decision"
      | "payment.fallback_used",
    metadata: Omit<Parameters<typeof logPaymentEvent>[4], "route">
  ) => {
    if (!observability) return;
    logPaymentEvent(log, level, event, repoVersion, {
      route: observability.route,
      ...metadata,
    });
  };

  // Helper: cache a payment failure before returning the result.
  // Consolidates the cache-write logic that was previously scattered across
  // 5 separate error paths (RPC, HTTP sponsored retry, HTTP sponsored direct,
  // HTTP structured failure, non-sponsored exception).
  let resolvedSenderStxAddress: string | undefined;
  async function returnWithCacheCheck(
    result: InboxPaymentVerification
  ): Promise<InboxPaymentVerification> {
    if (
      kv &&
      resolvedSenderStxAddress &&
      !result.success &&
      result.errorCode &&
      CACHEABLE_PAYMENT_FAILURE_CODES.has(result.errorCode)
    ) {
      await cachePaymentFailure(kv, resolvedSenderStxAddress, result.errorCode);
    }
    return result;
  }

  // Check circuit breaker before attempting any relay call.
  // When open, return 503-equivalent immediately to shed load.
  // P4: breaker state lives in caches.default (per-colo) instead of
  // KV; no longer carries an `openedAt` timestamp.
  {
    const cbState = await checkCircuitBreaker(log);
    if (cbState.open) {
      log.warn("Relay circuit breaker open — blocking request", {
        retryAfterSeconds: RELAY_CIRCUIT_BREAKER_RETRY_AFTER_SECONDS,
      });
      return {
        success: false,
        error: "Relay is temporarily unavailable. Please retry shortly.",
        errorCode: "RELAY_ERROR",
        retryAfterSeconds: RELAY_CIRCUIT_BREAKER_RETRY_AFTER_SECONDS,
      };
    }
  }

  // Validate network and asset
  const networkCAIP2 = networkToCAIP2(network);
  const expectedAsset = getSBTCAsset(network);

  // Build payment requirements with dynamic payTo
  const paymentRequirements: PaymentRequirementsV2 = buildInboxPaymentRequirements(
    recipientStxAddress,
    network,
    networkCAIP2
  );

  log.debug("Verifying inbox payment", {
    recipientStxAddress,
    expectedAsset,
    network: networkCAIP2,
    minAmount: paymentRequirements.amount,
  });

  // Check if payment is in sBTC (v2: check accepted.asset and payload.transaction)
  // `accepted` is optional in the x402 v2 wire format; use optional chaining to avoid
  // TypeError when the field is absent and defensively handle that case here.
  if (
    !paymentPayload.payload?.transaction ||
    paymentPayload.accepted?.asset !== expectedAsset
  ) {
    log.warn("Payment rejected: not sBTC", {
      acceptedAsset: paymentPayload.accepted?.asset,
      expectedAsset,
    });
    return {
      success: false,
      error: "Inbox messages require sBTC payment",
      errorCode: X402_ERROR_CODES.INVALID_PAYLOAD,
    };
  }

  // Message IDs are generated server-side in the route handler (not here).
  // paymentPayload.resource.url is the endpoint URL, not a message ID.

  // Determine if transaction is sponsored using stacks.js deserialization
  const txHex = paymentPayload.payload.transaction;
  let tx: StacksTransactionWire;
  try {
    tx = deserializeTransaction(txHex);
  } catch (error) {
    const errMsg = String(error);
    log.warn("Failed to deserialize transaction", { error: errMsg });
    return {
      success: false,
      error: "Invalid payment transaction format",
      errorCode: "INVALID_TRANSACTION_FORMAT",
    };
  }
  const isSponsored = tx.auth.authType === AuthType.Sponsored;

  // Extract sender STX address and nonce from the origin's spending condition
  // (works for both standard and sponsored auth types).
  const sc = tx.auth.spendingCondition;
  const senderVersion = addressHashModeToVersion(sc.hashMode, network);
  const senderStxAddress = addressToString({
    type: StacksWireType.Address,
    version: senderVersion,
    hash160: sc.signer,
  });
  resolvedSenderStxAddress = senderStxAddress;
  const senderNonce = sc.nonce.toString();

  // Check per-sender payment failure cache before hitting the relay.
  // When a sender's wallet had insufficient funds recently, skip the relay and
  // return the cached error immediately with Retry-After guidance.
  if (kv) {
    const cached = await getCachedPaymentFailure(kv, senderStxAddress);
    if (cached) {
      log.warn("Payment failure cache hit — skipping relay", {
        senderStxAddress,
        errorCode: cached.errorCode,
        cachedAt: cached.cachedAt,
      });
      // Compute remaining TTL so Retry-After reflects actual cache window left
      const elapsedSeconds = Math.floor(
        (Date.now() - new Date(cached.cachedAt).getTime()) / 1000
      );
      const remainingSeconds = Math.max(
        1,
        PAYMENT_FAILURE_CACHE_TTL_SECONDS - elapsedSeconds
      );
      return {
        success: false,
        error:
          "Payment rejected: insufficient sBTC balance (cached). Please add sBTC to your wallet before retrying.",
        errorCode: cached.errorCode,
        retryAfterSeconds: remainingSeconds,
      };
    }
  }

  let settleResult: SettlementResponseV2;

  if (isSponsored) {
    // Sponsored (gasless) payment: the relay sponsors + broadcasts it over the service
    // binding, or fails with a reason. Sponsorship is binding-only — the public relay
    // /settle does not sponsor.
    if (!relayRPC) {
      log.error("Sponsored payment received but X402_RELAY binding is missing");
      return {
        success: false,
        error: "Gasless payments are unavailable — sign a standard transaction that pays its own fee",
        errorCode: "RELAY_ERROR",
      };
    }
    try {
      const result = await relayRPC.sponsorPayment(txHex, {
        expectedRecipient: recipientStxAddress,
        minAmount: paymentRequirements.amount,
        tokenType: "sBTC",
      });
      if (!result.success) {
        log.warn("Relay refused sponsored payment", { code: result.code, error: result.error });
        if (cfEnv && result.code === "BROADCAST_FAILED") {
          await recordRelayFailure(cfEnv, cfCtx, log);
        }
        return returnWithCacheCheck({
          success: false,
          error: result.error,
          errorCode: mapRPCErrorCode(result.code),
          relayCode: result.code,
          ...(result.retryable && { retryAfterSeconds: 60 }),
        });
      }
      settleResult = { success: true, transaction: result.txid, payer: result.payer, network: networkCAIP2 };
    } catch (error) {
      return handleRelayException("Sponsored relay", error, log, cfEnv, cfCtx);
    }
  } else {
    log.debug("Settling non-sponsored transaction via relay", {
      relayUrl,
    });

    const verifier = new X402PaymentVerifier(relayUrl);

    try {
      settleResult = await verifier.settle(paymentPayload, {
        paymentRequirements,
      });
      log.debug("Relay settle result", { settleResult });
    } catch (error) {
      const result = await handleRelayException("Non-sponsored relay", error, log, cfEnv, cfCtx);
      return returnWithCacheCheck(result);
    }
  }

  // Check settlement success
  if (!settleResult.success) {
    log.error("Payment settlement failed", {
      errorReason: settleResult.errorReason,
    });
    return {
      success: false,
      error: settleResult.errorReason || "Payment settlement failed",
      errorCode: X402_ERROR_CODES.UNEXPECTED_SETTLE_ERROR,
      settleResult,
    };
  }

  // Extract payer address and transaction ID
  const payerStxAddress = settleResult.payer;
  const paymentTxid = settleResult.transaction || undefined;

  if (!payerStxAddress) {
    log.error("Settlement succeeded but no payer address");
    return {
      success: false,
      error: "Could not identify payer from payment",
      errorCode: X402_ERROR_CODES.SENDER_MISMATCH,
      settleResult,
    };
  }

  // Relay succeeded — reset circuit breaker so past failures don't linger.
  await resetCircuitBreaker(cfCtx, log);

  log.info("Inbox payment verified", {
    payerStxAddress,
    paymentTxid,
    recipientStxAddress,
    sponsored: isSponsored,
  });
  emitPaymentEvent("info", "payment.accepted", {
    paymentId: null,
    status: "confirmed",
    action: "accept_payment_for_delivery",
  });

  return {
    success: true,
    payerStxAddress,
    paymentTxid,
    settleResult,
  };
}

/**
 * sBTC FT transfers the payer sent, in event order. Every sBTC amount fits a
 * JS number exactly (21M BTC is 2.1e15 sats, under 2^53).
 */
function sbtcTransfersFromPayer(events: TxEvent[], sbtcContractId: string, payerStxAddress: string) {
  return events.flatMap((ev) =>
    ev.kind === "ft_transfer" &&
    ev.assetId.startsWith(`${sbtcContractId}::`) &&
    ev.sender === payerStxAddress
      ? [{ recipient: ev.recipient, amount: Number(ev.amount) }]
      : []
  );
}

/** The answer to a Hiro read that failed. Only `not_found` and `rejected` judge the txid. */
function hiroFailureResult(failure: HiroFailure): InboxPaymentVerification {
  switch (failure.kind) {
    case "not_found":
      return {
        success: false,
        error: "Transaction not found. It may not be confirmed yet.",
        errorCode: "TXID_NOT_FOUND",
      };
    case "rejected":
      return {
        success: false,
        error: `The Stacks API rejected the txid (HTTP ${failure.status}). Check it is the 64-hex-character txid of the payment.`,
        errorCode: "API_ERROR",
      };
    case "rate_limited":
      return {
        success: false,
        error: "Stacks API rate limit reached. Please retry after a short delay.",
        errorCode: "RATE_LIMITED",
        retryAfterSeconds: failure.retryAfterSeconds,
      };
    case "unavailable":
      return {
        success: false,
        error: `Stacks API unavailable: ${failure.detail}`,
        errorCode: "API_ERROR",
        retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
      };
  }
}

/** A uint argument's value, from its Clarity repr (e.g. "u100"), or null. */
function uintArg(repr: string | undefined): number | null {
  const m = repr?.match(/^u(\d+)$/);
  return m ? Number(m[1]) : null;
}

/**
 * Verify a confirmed on-chain txid as payment proof for inbox message recovery.
 *
 * Recovery path for when x402 settlement times out but the sBTC transfer
 * succeeded on-chain. Validates the tx is a confirmed sBTC SIP-010 transfer
 * with sufficient amount to the expected recipient, made directly or through
 * a contract that forwards to it.
 */
export async function verifyTxidPayment(
  txid: string,
  recipientStxAddress: string,
  network: "mainnet" | "testnet" = "mainnet",
  logger?: Logger,
  kv?: KVNamespace,
  hiroApiKey?: string
): Promise<InboxPaymentVerification> {
  const log = logger || NOOP_LOGGER;

  const fullTxid = normalizeTxid(txid);
  const normalizedTxid = fullTxid.slice(2);

  const apiBase = network === "mainnet" ? STACKS_API_BASE : STACKS_API_TESTNET_BASE;
  const init: RequestInit = { method: "GET", headers: buildHiroHeaders(hiroApiKey) };
  const client: HiroClient = { apiBase, fetch: (url) => stacksApiFetch(url, init, { logger: log }) };
  // Event pages fail fast (see TX_EVENT_PAGE_FETCH_CONFIG).
  const pageClient: HiroClient = {
    apiBase,
    fetch: (url) => stacksApiFetch(url, init, { ...TX_EVENT_PAGE_FETCH_CONFIG, logger: log }),
  };

  log.info("Verifying txid payment recovery", {
    txid: fullTxid,
    recipientStxAddress,
    network,
  });

  const pendingCacheKey = `inbox:pending-txid:${normalizedTxid}`;
  const putPending = async (state: "not_found" | "not_confirmed") => {
    if (!kv) return;
    try {
      await kv.put(pendingCacheKey, state, { expirationTtl: 300 });
    } catch (err) {
      log.warn("[verifyTxidPayment] KV pending cache write failed", { error: String(err), txid: fullTxid });
    }
  };

  // 1. Confirmed transactions are immutable -- check positive cache first
  const cached = readCachedTx(await getCachedTransaction(normalizedTxid, kv, log));
  let tx: StacksTx;
  if (cached) {
    log.info("Txid verification: cache hit", { txid: fullTxid });
    tx = cached.tx;
  } else {
    // 2. Negative cache: if this txid was recently checked, skip the API call.
    //    Cached value distinguishes "not_found" (404) from "not_confirmed" (seen but pending).
    if (kv) {
      const pendingEntry = await kv.get(pendingCacheKey);
      if (pendingEntry) {
        log.info("Txid verification: pending cache hit, skipping API call", { txid: fullTxid, cachedState: pendingEntry });
        if (pendingEntry === "not_confirmed") {
          return {
            success: false,
            error: "Transaction is known but not yet confirmed.",
            errorCode: "TX_NOT_CONFIRMED",
          };
        }
        return hiroFailureResult({ kind: "not_found" });
      }
    }

    // 3. Fetch from API
    const read = await fetchStacksTx(client, fullTxid);
    if (!read.ok) {
      if (read.failure.kind === "not_found") await putPending("not_found");
      log.warn("[verifyTxidPayment] Stacks API read failed", { txid: fullTxid, failure: read.failure });
      return hiroFailureResult(read.failure);
    }
    tx = read.value;
  }

  // Require confirmed, successful transaction
  if (tx.status !== "success") {
    log.warn("Transaction not successful", { status: tx.status });
    // Cache the pending/failed state to prevent redundant API calls.
    await putPending("not_confirmed");
    return {
      success: false,
      error: `Transaction status is "${tx.status}", expected "success"`,
      errorCode: "TX_NOT_CONFIRMED",
    };
  }

  // One fire-and-forget write of `cache:tx:{txid}` per request. A routed call
  // writes after its events are loaded (below), so the entry carries them.
  const sbtcContract = SBTC_CONTRACTS[network];
  const expectedContractId = `${sbtcContract.address}.${sbtcContract.name}`;
  const call = tx.contractCall;
  const isRouted = tx.type === "contract_call" && call != null && call.contractId !== expectedContractId;
  const cacheTx = (progress: TxEventsProgress) => {
    const entry: CachedTx = { schema: "hiro-v3", tx, ...progress };
    setCachedTransaction(normalizedTxid, entry, kv, log).catch((err) => {
      log.warn("verifyTxidPayment.kv_cache_write_failed", {
        error: String(err),
        txid: fullTxid,
      });
    });
  };
  if (!cached && !isRouted) cacheTx({ events: [], nextCursor: null });

  // Require contract call (not a token transfer or other tx type)
  if (tx.type !== "contract_call" || !call) {
    return {
      success: false,
      error: "Transaction is not a contract call",
      errorCode: "INVALID_TX_TYPE",
    };
  }

  // Verify the call targets the sBTC token contract's transfer function
  // A call to another contract is accepted when it forwards to the sBTC
  // transfer (e.g. a gasless transfer): the payment is then read from the sBTC
  // FT events, which the calling contract cannot forge, not from its args.
  if (isRouted) {
    // A payment late in a long transaction sits past the first events page.
    // Paging stops at the first payment the checks below accept; a refusal is
    // only issued once every page is read (or `EVENTS_TRUNCATED`).
    const payerStxAddress = tx.sender;
    const paymentFound = (evs: TxEvent[]) =>
      sbtcTransfersFromPayer(evs, expectedContractId, payerStxAddress).some(
        (ev) => ev.recipient === recipientStxAddress && ev.amount >= INBOX_PRICE_SATS
      );
    const events = await boundTxEventsGap(
      await loadTxEvents({ first: client, rest: pageClient }, tx, paymentFound, cached ?? undefined),
      normalizedTxid,
      kv
    );
    // Cache only a load that will not change on retry, and only when the
    // entry is new or gained events: a failed page must not rewrite it.
    const settled = events.state !== "unreachable" && events.state !== "incomplete";
    if (settled && (!cached || events.pages > 0)) cacheTx(events);
    if (events.state === "unreachable") {
      log.warn("[verifyTxidPayment] could not read the transaction events", {
        txid: fullTxid,
        failure: events.failure,
      });
      return hiroFailureResult(events.failure);
    }
    if (events.state === "truncated" || events.state === "incomplete") {
      // The payment may be on-chain: never tell the sender to pay again.
      const why =
        events.state === "truncated"
          ? `Transaction has ${tx.eventCount} events and the payment is not in the first ${TX_EVENT_MAX}`
          : events.detail;
      return {
        success: false,
        error: `${why}, so it cannot be verified automatically.`,
        errorCode: "EVENTS_TRUNCATED",
      };
    }

    const fromPayer = sbtcTransfersFromPayer(events.events, expectedContractId, payerStxAddress);
    if (fromPayer.length === 0) {
      return {
        success: false,
        error: `Transaction is not an sBTC transfer (contract: ${call.contractId})`,
        errorCode: "NOT_SBTC_TRANSFER",
      };
    }
    // Search every transfer, not the first: a fee may move before the payment.
    const toRecipient = fromPayer.filter((ev) => ev.recipient === recipientStxAddress);
    if (toRecipient.length === 0) {
      return {
        success: false,
        error: `No sBTC transfer to expected recipient ${recipientStxAddress}`,
        errorCode: "RECIPIENT_MISMATCH",
      };
    }
    const transferAmount = Math.max(...toRecipient.map((ev) => ev.amount));
    if (!(transferAmount >= INBOX_PRICE_SATS)) {
      return {
        success: false,
        error: `Transfer amount ${transferAmount} sats is below minimum ${INBOX_PRICE_SATS} sats`,
        errorCode: "INSUFFICIENT_AMOUNT",
      };
    }

    log.info("Txid payment verified", {
      txid: fullTxid,
      payerStxAddress,
      transferAmount,
      recipientStxAddress,
    });

    return {
      success: true,
      payerStxAddress,
      paymentTxid: normalizedTxid,
    };
  }

  if (call.functionName !== "transfer") {
    return {
      success: false,
      error: `Unexpected function: ${call.functionName}`,
      errorCode: "NOT_SBTC_TRANSFER",
    };
  }

  // Parse SIP-010 transfer args: (amount uint, sender principal, recipient principal, memo (optional buff))
  const amountArg = call.args.find((a) => a.name === "amount");
  const recipientArg = call.args.find((a) => a.name === "recipient");

  if (!amountArg || !recipientArg) {
    return {
      success: false,
      error: "Missing amount or recipient in transfer args",
      errorCode: "INVALID_TX_ARGS",
    };
  }

  const transferAmount = uintArg(amountArg.repr);
  if (transferAmount === null) {
    return {
      success: false,
      error: `Cannot parse amount: ${amountArg.repr}`,
      errorCode: "INVALID_TX_ARGS",
    };
  }

  if (transferAmount < INBOX_PRICE_SATS) {
    return {
      success: false,
      error: `Transfer amount ${transferAmount} sats is below minimum ${INBOX_PRICE_SATS} sats`,
      errorCode: "INSUFFICIENT_AMOUNT",
    };
  }

  // Strip Clarity principal quote prefix ('SP... -> SP...)
  const recipientAddress = recipientArg.repr.replace(/^'/, "");
  if (recipientAddress !== recipientStxAddress) {
    return {
      success: false,
      error: `Transfer recipient ${recipientAddress} does not match expected ${recipientStxAddress}`,
      errorCode: "RECIPIENT_MISMATCH",
    };
  }

  const payerStxAddress = tx.sender;

  log.info("Txid payment verified", {
    txid: fullTxid,
    payerStxAddress,
    transferAmount,
    recipientStxAddress,
  });

  return {
    success: true,
    payerStxAddress,
    paymentTxid: normalizedTxid,
  };
}
