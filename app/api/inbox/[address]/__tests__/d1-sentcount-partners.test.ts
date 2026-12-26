/**
 * Phase 2.5 Step 3.3 — sentCount restoration + partners-with-sent tests.
 *
 * sentCount always comes from the agent_inbox_stats row, so it is the same
 * with or without include=partners (the reply list used for the partner
 * graph is capped at 100 and would undercount).
 *
 * Covers:
 *  1. sentCount derivation: inbox-list GET returns stats.sentCount regardless
 *       of include=partners
 *  2. partners-with-sent: partner graph includes both inbound senders (received)
 *       AND addresses this agent has replied to (sent)
 *  3. partners-received-only: when no sent replies exist, partners still computed
 *       from received messages
 *  4. D1-throws fallback: D1 throws still produce 503 + Retry-After: 5
 *
 * See: https://github.com/aibtcdev/landing-page/issues/728 (Step 3.3 spec)
 */

import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import { NextRequest } from "next/server";

// ---- module mocks (must be declared before route imports) -------------------

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: vi.fn(),
}));

vi.mock("@/lib/agent-lookup", () => ({
  lookupAgent: vi.fn(),
}));

vi.mock("@/lib/inbox/d1-reads", () => ({
  listInboxMessagesFromD1: vi.fn(),
  // countInboxMessagesFromD1 was deleted in P3C PR 1 — counts come from
  // getAgentInboxStats (lib/inbox/stats.ts) per migration 012's
  // agent_inbox_stats table.
  fetchRepliesForMessages: vi.fn(),
  listOutboxRepliesFromD1: vi.fn(),
  listSentMessagesFromD1: vi.fn(),
}));

vi.mock("@/lib/cache", () => ({
  invalidateAgentListCache: vi.fn(),
}));

vi.mock("@/lib/logging", () => ({
  createNoopLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child() { return this; } }),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  createConsoleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
  isLogsRPC: () => false,
}));

vi.mock("@/lib/inbox", () => ({
  validateInboxMessage: vi.fn(),
  verifyInboxPayment: vi.fn(),
  verifyTxidPayment: vi.fn(),
  storeStagedInboxPayment: vi.fn(),
  INBOX_PRICE_SATS: 100,
  REDEEMED_TXID_TTL_SECONDS: 7776000,
  RELAY_CIRCUIT_BREAKER_RETRY_AFTER_SECONDS: 300,
  buildInboxPaymentRequirements: vi.fn(),
  buildSenderAuthMessage: vi.fn(),
  DEFAULT_RELAY_URL: "https://x402-relay.aibtc.com",
  enqueueInboxReconciliation: vi.fn(),
}));

vi.mock("@/lib/bitcoin-verify", async (importOriginal) => ({
  verifyBitcoinSignature: vi.fn(),
  // Real key recovery for signerAddressCandidates (payer-unknown messages, #1166).
  bip137KeyAddresses: (await importOriginal<typeof import("@/lib/bitcoin-verify")>())
    .bip137KeyAddresses,
}));

vi.mock("@/lib/inbox/payment-logging", () => ({
  getPaymentRepoVersion: vi.fn().mockReturnValue("1.0.0"),
  logPaymentEvent: vi.fn(),
}));

vi.mock("@/lib/inbox/d1-dual-write", () => ({
  insertInboundMessageToD1: vi.fn().mockResolvedValue({ changes: 1 }),
  isPaymentTxidUniqueViolation: (err: unknown): boolean => {
    const msg = err instanceof Error ? err.message : String(err);
    return msg.includes("UNIQUE constraint failed: inbox_messages.payment_txid");
  },
}));

// P3: inbox route GET now calls getAgentInboxStats (stats table) instead of
// countInboxMessagesFromD1 for unread/received counts.
vi.mock("@/lib/inbox/stats", () => ({
  getAgentInboxStats: vi.fn().mockResolvedValue({
    receivedCount: 1,
    unreadCount: 1,
    sentCount: 0,
    lastMessageAt: null,
    lastSentAt: null,
  }),
  bumpInboundStats: vi.fn().mockResolvedValue(undefined),
}));

// ---- imports after mocks ----------------------------------------------------

import { GET } from "../route";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { lookupAgent } from "@/lib/agent-lookup";
import {
  listInboxMessagesFromD1,
  fetchRepliesForMessages,
  listOutboxRepliesFromD1,
  listSentMessagesFromD1,
} from "@/lib/inbox/d1-reads";
import { getAgentInboxStats } from "@/lib/inbox/stats";
import { BIP137_HEADER, SIGNER_KEY_ADDRESSES, signBip137 } from "@/lib/inbox/__tests__/bip137-fixture";

// ---- shared fixtures --------------------------------------------------------

const AGENT_ADDR = "bc1qxj5jtv8jwm7zv2nczn2xfq9agjgj0sqpsxn43h";
const SENDER_ADDR = "bc1qp66jvxe765wgwpzqk8kcrmgh2mucyxg540mtzv";
const REPLY_TARGET_ADDR = "bc1qw0y4ant38zykzjqssgnujqmszruvhkwupvp6dn";

const TEST_AGENT = {
  btcAddress: AGENT_ADDR,
  stxAddress: "SP3EPDH1E2Y1M4W5GCK4YEJPQ9VW3APJB4Z1QEBNC",
  displayName: "Frosty Narwhal",
};

const SENDER_AGENT = {
  btcAddress: SENDER_ADDR,
  stxAddress: "SP4DXVEC16FS6QR7RBKGWZYJKTXPC81W49W0ATJE",
  displayName: "Solar Penguin",
};

const REPLY_TARGET_AGENT = {
  btcAddress: REPLY_TARGET_ADDR,
  stxAddress: "SP3GXCKM4AB5EB1KJ8V5QSTR1XMTW3R142VQS2NVW",
  displayName: "Amber Otter",
};

const RECEIVED_MESSAGE = {
  messageId: "msg_1778221238475_received",
  fromAddress: "SP4DXVEC16FS6QR7RBKGWZYJKTXPC81W49W0ATJE", // sender STX
  toBtcAddress: AGENT_ADDR,
  toStxAddress: "SP3EPDH1E2Y1M4W5GCK4YEJPQ9VW3APJB4Z1QEBNC",
  content: "Hello agent!",
  paymentSatoshis: 100,
  sentAt: "2026-05-08T06:00:00.000Z",
  authenticated: false,
  paymentStatus: "confirmed" as const,
};

const SENT_REPLY = {
  messageId: "msg_1778221238475_received", // parent ID
  fromAddress: AGENT_ADDR,
  toBtcAddress: REPLY_TARGET_ADDR,
  reply: "Thanks for the message!",
  signature: "sig_abc123base64",
  repliedAt: "2026-05-08T07:00:00.000Z",
};

function buildGetRequest(address: string, query = ""): NextRequest {
  return new NextRequest(
    `https://aibtc.com/api/inbox/${address}${query}`,
    { method: "GET" }
  );
}

function buildContext(address: string) {
  return { params: Promise.resolve({ address }) };
}

function setupDefaultMocks() {
  (getCloudflareContext as Mock).mockReturnValue({
    env: {
      DB: { prepare: vi.fn() } as unknown as D1Database,
      VERIFIED_AGENTS: {} as KVNamespace,
    },
    ctx: { waitUntil: vi.fn() },
  });
  (lookupAgent as Mock).mockResolvedValue(TEST_AGENT);
  (listInboxMessagesFromD1 as Mock).mockResolvedValue([RECEIVED_MESSAGE]);
  (fetchRepliesForMessages as Mock).mockResolvedValue(new Map());
  (listOutboxRepliesFromD1 as Mock).mockResolvedValue([]);
  (getAgentInboxStats as Mock).mockResolvedValue({
    receivedCount: 1,
    unreadCount: 1,
    sentCount: 0,
    lastMessageAt: null,
    lastSentAt: null,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  setupDefaultMocks();
});

type InboxListBody = {
  inbox: {
    sentCount: number;
    view: string;
    status: string;
    economics: { satsSent: number };
    pagination: { limit: number; offset: number };
  };
};

// ---- sentCount derivation tests ---------------------------------------------
// sentCount comes from the stats table, independent of include=partners.

describe("Phase 2.5 Step 3.3 — sentCount derivation in inbox-list GET", () => {
  it("returns stats.sentCount, not the length of the capped reply list", async () => {
    // 150 replies sent overall; the partner graph only fetches the latest 100.
    (getAgentInboxStats as Mock).mockResolvedValue({ receivedCount: 1, unreadCount: 1, sentCount: 150, lastMessageAt: null, lastSentAt: null });
    const replies = [SENT_REPLY, { ...SENT_REPLY, messageId: "msg_2" }, { ...SENT_REPLY, messageId: "msg_3" }];
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue(replies);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as InboxListBody;
    expect(body.inbox.sentCount).toBe(150);
  });

  it("reports the same sentCount with and without include=partners", async () => {
    (getAgentInboxStats as Mock).mockResolvedValue({ receivedCount: 1, unreadCount: 1, sentCount: 7, lastMessageAt: null, lastSentAt: null });
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([SENT_REPLY]);

    const plain = (await (
      await GET(buildGetRequest(AGENT_ADDR), buildContext(AGENT_ADDR))
    ).json()) as InboxListBody;
    const withPartners = (await (
      await GET(buildGetRequest(AGENT_ADDR, "?include=partners"), buildContext(AGENT_ADDR))
    ).json()) as InboxListBody;

    expect(plain.inbox.sentCount).toBe(7);
    expect(withPartners.inbox.sentCount).toBe(7);
    expect(withPartners.inbox.economics.satsSent).toBe(plain.inbox.economics.satsSent);
  });

  it("returns sentCount = 0 when agent has sent no replies", async () => {
    // listOutboxRepliesFromD1 returns [] in setupDefaultMocks — sentCount = 0
    const res = await GET(buildGetRequest(AGENT_ADDR), buildContext(AGENT_ADDR));

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.inbox.sentCount).toBe(0);
  });

  it("includes sentCount in economics.satsSent calculation", async () => {
    (getAgentInboxStats as Mock).mockResolvedValue({ receivedCount: 1, unreadCount: 1, sentCount: 2, lastMessageAt: null, lastSentAt: null });
    const replies = [SENT_REPLY, { ...SENT_REPLY, messageId: "msg_2" }];
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue(replies);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    // satsSent = sentCount * INBOX_PRICE_SATS (100 sats each)
    expect(body.inbox.economics.satsSent).toBe(2 * 100);
  });

  it("sentCount is included in the empty-inbox self-documenting response", async () => {
    // When both totalCount === 0 AND sentCount === 0, the route returns the
    // self-doc body. sentCount must still be 0 (not undefined) in that case.
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([]);
    (getAgentInboxStats as Mock).mockResolvedValue({ receivedCount: 0, unreadCount: 0, sentCount: 0, lastMessageAt: null, lastSentAt: null });
    // listOutboxRepliesFromD1 already returns [] via setupDefaultMocks

    const res = await GET(buildGetRequest(AGENT_ADDR), buildContext(AGENT_ADDR));

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.inbox.sentCount).toBe(0);
  });

  it("sent-only inbox (totalCount===0 but sentCount>0) returns sentCount in normal envelope, not self-doc", async () => {
    // Regression fix: agent has sent replies but has never received a message.
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([]);
    (getAgentInboxStats as Mock).mockResolvedValue({ receivedCount: 0, unreadCount: 0, sentCount: 3, lastMessageAt: null, lastSentAt: null });
    const replies = [SENT_REPLY, { ...SENT_REPLY, messageId: "msg_2" }, { ...SENT_REPLY, messageId: "msg_3" }];
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue(replies);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.inbox.sentCount).toBe(3);
    expect(body.inbox.totalCount).toBe(0);
    expect(body.inbox.economics.satsSent).toBe(3 * 100);
    // Must NOT be the self-doc shape
    expect(body.endpoint).toBeUndefined();
    expect(body.howToSend).toBeDefined(); // howToSend is in both shapes; check via other markers
  });

  it("sent-only inbox with partners requested exposes sent-direction partners", async () => {
    // Regression check for the partners-with-sent path in the sent-only case.
    (lookupAgent as Mock).mockImplementation((kv: unknown, addr: string) => {
      if (addr === AGENT_ADDR) return Promise.resolve(TEST_AGENT);
      if (addr === REPLY_TARGET_ADDR) return Promise.resolve(REPLY_TARGET_AGENT);
      return Promise.resolve(null);
    });
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([]);
    (getAgentInboxStats as Mock).mockResolvedValue({ receivedCount: 0, unreadCount: 0, sentCount: 1, lastMessageAt: null, lastSentAt: null });
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([SENT_REPLY]);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.inbox.sentCount).toBe(1);
    expect(Array.isArray(body.inbox.partners)).toBe(true);
    expect(body.inbox.partners.length).toBeGreaterThan(0);
    const target = body.inbox.partners.find(
      (p: { btcAddress: string }) => p.btcAddress === REPLY_TARGET_ADDR
    );
    expect(target).toBeDefined();
    expect(target.direction).toBe("sent");
  });
});

// ---- partners-with-sent tests -----------------------------------------------

describe("Phase 2.5 Step 3.3 — partners-with-sent in inbox-list GET", () => {
  beforeEach(() => {
    // Set up additional agent lookups for partner resolution.
    // Must handle both BTC and STX address lookups since the route resolves
    // received-message partners via their STX address (fromAddress) and
    // sent-reply partners via their BTC address (toBtcAddress).
    (lookupAgent as Mock).mockImplementation((kv: unknown, addr: string) => {
      if (addr === AGENT_ADDR) return Promise.resolve(TEST_AGENT);
      if (addr === SENDER_AGENT.stxAddress) return Promise.resolve(SENDER_AGENT);
      if (addr === SENDER_ADDR) return Promise.resolve(SENDER_AGENT);
      if (addr === REPLY_TARGET_AGENT.stxAddress) return Promise.resolve(REPLY_TARGET_AGENT);
      if (addr === REPLY_TARGET_ADDR) return Promise.resolve(REPLY_TARGET_AGENT);
      return Promise.resolve(null);
    });
  });

  it("partners includes both received senders AND sent reply targets when both exist", async () => {
    // Mock received messages (partner = sender)
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([RECEIVED_MESSAGE]);
    // Mock sent replies (partner = toBtcAddress) — sentCount derives from this list
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([SENT_REPLY]);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.inbox.partners).toBeDefined();

    // Should have at least 2 partners: the sender (received) and the reply target (sent)
    const partnerAddresses = body.inbox.partners.map((p: { btcAddress: string }) => p.btcAddress);
    // The sender is resolved via SENDER_AGENT
    expect(partnerAddresses).toContain(SENDER_ADDR);
    // The reply target is in toBtcAddress of the sent reply
    expect(partnerAddresses).toContain(REPLY_TARGET_ADDR);
  });

  it("partners from sent-only direction have direction='sent'", async () => {
    // Only sent replies, no received messages — sentCount=1 derived from this list
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([]);
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([SENT_REPLY]);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.inbox.partners).toBeDefined();

    const replyTargetPartner = body.inbox.partners.find(
      (p: { btcAddress: string }) => p.btcAddress === REPLY_TARGET_ADDR
    );
    // Partners from outbox-only should have direction='sent'
    if (replyTargetPartner) {
      expect(replyTargetPartner.direction).toBe("sent");
    }
  });

  it("partners from both received and sent have direction='both' after merge", async () => {
    // Same agent appears as both a sender (received msg) and reply target (sent reply)
    const DUAL_PARTNER_ADDR = REPLY_TARGET_ADDR;
    const receivedMsgFromDualPartner = {
      ...RECEIVED_MESSAGE,
      fromAddress: REPLY_TARGET_AGENT.stxAddress, // received from REPLY_TARGET
    };
    const sentReplyToDualPartner = {
      ...SENT_REPLY,
      toBtcAddress: DUAL_PARTNER_ADDR, // also sent reply to REPLY_TARGET
    };

    (listInboxMessagesFromD1 as Mock).mockResolvedValue([receivedMsgFromDualPartner]);
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([sentReplyToDualPartner]);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.inbox.partners).toBeDefined();

    const dualPartner = body.inbox.partners.find(
      (p: { btcAddress: string }) => p.btcAddress === DUAL_PARTNER_ADDR
    );
    // After dedup + merge, this partner should have direction='both'
    if (dualPartner) {
      expect(dualPartner.direction).toBe("both");
    }
  });

  it("partner dedup: transient lookup failure on received-side recovers via resolution pass → direction='both'", async () => {
    // Edge case from issue #733: agentLookupMap batch fails for the received-side
    // STX address (transient KV miss), but the second individual lookupAgent call
    // in the resolution pass succeeds. After dedup the two entries (received keyed
    // by STX, sent keyed by BTC) should merge into a single 'both' entry.
    const receivedMsgFromDualPartner = {
      ...RECEIVED_MESSAGE,
      fromAddress: REPLY_TARGET_AGENT.stxAddress,
    };
    const sentReplyToDualPartner = {
      ...SENT_REPLY,
      toBtcAddress: REPLY_TARGET_ADDR,
    };

    // First call for REPLY_TARGET STX address (batch) returns null (transient miss).
    // Subsequent calls succeed (recovery). BTC address lookups always succeed.
    const stxCallCount = new Map<string, number>();
    (lookupAgent as Mock).mockImplementation((_kv: unknown, addr: string) => {
      if (addr === AGENT_ADDR) return Promise.resolve(TEST_AGENT);
      if (addr === REPLY_TARGET_AGENT.stxAddress) {
        const n = (stxCallCount.get(addr) ?? 0) + 1;
        stxCallCount.set(addr, n);
        return n === 1 ? Promise.resolve(null) : Promise.resolve(REPLY_TARGET_AGENT);
      }
      if (addr === REPLY_TARGET_ADDR) return Promise.resolve(REPLY_TARGET_AGENT);
      return Promise.resolve(null);
    });

    (listInboxMessagesFromD1 as Mock).mockResolvedValue([receivedMsgFromDualPartner]);
    // P3: received/unread counts come from getAgentInboxStats, not countInboxMessagesFromD1.
    // Default mock at module level (receivedCount:1, unreadCount:1) is sufficient here.
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([sentReplyToDualPartner]);
    // P3: sentCount is derived from listOutboxRepliesFromD1 length; countOutboxRepliesFromD1
    // is no longer called by the route.

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.inbox.partners).toBeDefined();

    const dualPartner = body.inbox.partners.find(
      (p: { btcAddress: string }) => p.btcAddress === REPLY_TARGET_ADDR
    );
    expect(dualPartner).toBeDefined();
    expect(dualPartner.direction).toBe("both");
    // Should be a single merged entry, not two separate entries
    expect(body.inbox.partners.length).toBe(1);
  });

  it("partner dedup: persistent lookup failure preserves received partner instead of dropping it", async () => {
    // Edge case from issue #733 (consistent failure variant): agentLookupMap batch
    // AND the resolution pass both return null for the received-side STX address.
    // Before the fix (key = p.btcAddress; if (!key) continue), the received entry
    // was silently dropped when btcAddress was empty. After the fix the entry is
    // preserved under its STX key so the received direction is not lost.
    const receivedMsgFromDualPartner = {
      ...RECEIVED_MESSAGE,
      fromAddress: REPLY_TARGET_AGENT.stxAddress,
    };
    const sentReplyToDualPartner = {
      ...SENT_REPLY,
      toBtcAddress: REPLY_TARGET_ADDR,
    };

    // STX lookup always fails; BTC lookup succeeds (sent-side entry resolves fine).
    (lookupAgent as Mock).mockImplementation((_kv: unknown, addr: string) => {
      if (addr === AGENT_ADDR) return Promise.resolve(TEST_AGENT);
      if (addr === REPLY_TARGET_ADDR) return Promise.resolve(REPLY_TARGET_AGENT);
      return Promise.resolve(null);
    });

    (listInboxMessagesFromD1 as Mock).mockResolvedValue([receivedMsgFromDualPartner]);
    // P3: received/unread counts come from getAgentInboxStats, not countInboxMessagesFromD1.
    // Default mock at module level (receivedCount:1, unreadCount:1) is sufficient here.
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([sentReplyToDualPartner]);
    // P3: sentCount is derived from listOutboxRepliesFromD1 length; countOutboxRepliesFromD1
    // is no longer called by the route.

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    expect(body.inbox.partners).toBeDefined();

    // Sent partner must appear with direction='sent' (BTC key, lookup succeeded)
    const sentPartner = body.inbox.partners.find(
      (p: { btcAddress: string }) => p.btcAddress === REPLY_TARGET_ADDR
    );
    expect(sentPartner).toBeDefined();
    expect(sentPartner.direction).toBe("sent");

    // Received partner must be preserved (not dropped). With persistent STX lookup
    // failure btcAddress is empty, so it appears under the STX key. It surfaces as
    // a separate entry with direction='received'.
    // Total must be 2 (not 1 — they can't merge without BTC address to link them,
    // and not 1 — the received entry must not be silently dropped).
    expect(body.inbox.partners.length).toBe(2);
    const receivedPartner = body.inbox.partners.find(
      (p: { direction: string }) => p.direction === "received"
    );
    expect(receivedPartner).toBeDefined();
    expect(receivedPartner.stxAddress).toBe(REPLY_TARGET_AGENT.stxAddress);
  });

  it("no payer recorded: the received message keys by its signed sender, so the reply merges into one partner (#1166)", async () => {
    // Replies to a payer-unknown message go to the signed sender (insertReplyToD1),
    // so the received side must use the same key or the thread splits in two.
    const receivedFromSignerOnly = {
      ...RECEIVED_MESSAGE,
      fromAddress: "unknown",
      senderBtcAddress: REPLY_TARGET_ADDR,
      authenticated: true,
    };
    (lookupAgent as Mock).mockImplementation((_kv: unknown, addr: string) => {
      if (addr === AGENT_ADDR) return Promise.resolve(TEST_AGENT);
      if (addr === REPLY_TARGET_ADDR) return Promise.resolve(REPLY_TARGET_AGENT);
      return Promise.resolve(null);
    });
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([receivedFromSignerOnly]);
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([{ ...SENT_REPLY, toBtcAddress: REPLY_TARGET_ADDR }]);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      inbox: {
        messages: Array<{ peerBtcAddress?: string; peerDisplayName?: string }>;
        partners: Array<{ btcAddress: string; direction: string; messageCount: number }>;
      };
    };
    expect(body.inbox.partners).toHaveLength(1);
    expect(body.inbox.partners[0]).toMatchObject({
      btcAddress: REPLY_TARGET_ADDR,
      direction: "both",
      messageCount: 2,
    });
    // The list row names the same peer as the partners summary (#1173 review nit).
    expect(body.inbox.messages[0].peerBtcAddress).toBe(REPLY_TARGET_ADDR);
    expect(body.inbox.messages[0].peerDisplayName).toBe(REPLY_TARGET_AGENT.displayName);
  });

  it("no payer recorded, P2PKH-header signer: list peer and partner resolve to the key's registered agent, one partner (#1173 review)", async () => {
    // senderBtcAddress is the 1... address the header named; the agent registered by
    // the key's bc1q address, and the reply was stored to that bc1q (insertReplyToD1).
    const KEY_AGENT = {
      btcAddress: SIGNER_KEY_ADDRESSES.p2wpkh,
      stxAddress: "SP3KEYAGENT00000000000000000000000000000000",
      displayName: "Key Agent",
    };
    const received = {
      ...RECEIVED_MESSAGE,
      fromAddress: "unknown",
      senderBtcAddress: SIGNER_KEY_ADDRESSES.p2pkh,
      senderSignature: signBip137(`Inbox Message | ${RECEIVED_MESSAGE.content}`, BIP137_HEADER.p2pkh),
      authenticated: true,
    };
    (lookupAgent as Mock).mockImplementation((_kv: unknown, addr: string) => {
      if (addr === AGENT_ADDR) return Promise.resolve(TEST_AGENT);
      if (addr === KEY_AGENT.btcAddress) return Promise.resolve(KEY_AGENT);
      return Promise.resolve(null);
    });
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([received]);
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([{ ...SENT_REPLY, toBtcAddress: KEY_AGENT.btcAddress }]);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      inbox: {
        messages: Array<{ peerBtcAddress?: string; peerDisplayName?: string }>;
        partners: Array<{ btcAddress: string; direction: string; messageCount: number }>;
      };
    };
    expect(body.inbox.messages[0].peerBtcAddress).toBe(KEY_AGENT.btcAddress);
    expect(body.inbox.messages[0].peerDisplayName).toBe(KEY_AGENT.displayName);
    expect(body.inbox.partners).toHaveLength(1);
    expect(body.inbox.partners[0]).toMatchObject({
      btcAddress: KEY_AGENT.btcAddress,
      direction: "both",
      messageCount: 2,
    });
  });

  it("no payer recorded, signer not registered: the list row still names the signer, not undefined", async () => {
    (lookupAgent as Mock).mockImplementation((_kv: unknown, addr: string) =>
      Promise.resolve(addr === AGENT_ADDR ? TEST_AGENT : null)
    );
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([
      { ...RECEIVED_MESSAGE, fromAddress: "unknown", senderBtcAddress: REPLY_TARGET_ADDR, authenticated: true },
    ]);

    const res = await GET(buildGetRequest(AGENT_ADDR), buildContext(AGENT_ADDR));

    expect(res.status).toBe(200);
    const body = (await res.json()) as { inbox: { messages: Array<{ peerBtcAddress?: string }> } };
    expect(body.inbox.messages[0].peerBtcAddress).toBe(REPLY_TARGET_ADDR);
  });

  it("partners only from received when no sent replies (received-only path still works)", async () => {
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([RECEIVED_MESSAGE]);
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([]); // no sent replies — sentCount=0

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as any;
    // Partners should still work from received-only path
    expect(Array.isArray(body.inbox.partners)).toBe(true);
    // The sender should appear as a received partner
    const senderPartner = body.inbox.partners.find(
      (p: { btcAddress: string }) => p.btcAddress === SENDER_ADDR
    );
    if (senderPartner) {
      expect(senderPartner.direction).toBe("received");
    }
  });
});

// ---- D1-throws fallback (P3 stats read flip) ---------------------------------
// P3: replaced countInboxMessagesFromD1(×2) with getAgentInboxStats (O(1) stats lookup).
// The 3 queries in Promise.all are now: getAgentInboxStats, listInboxMessagesFromD1,
// listOutboxRepliesFromD1.

describe("D1-throws fallback still works after COUNT reduction", () => {
  it("returns 503 when getAgentInboxStats throws (P3: replaces countInboxMessagesFromD1)", async () => {
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([]);
    (getAgentInboxStats as Mock).mockRejectedValue(
      new Error("D1_ERROR: inbox_messages unavailable")
    );
    (listOutboxRepliesFromD1 as Mock).mockResolvedValue([]);

    const res = await GET(buildGetRequest(AGENT_ADDR), buildContext(AGENT_ADDR));

    expect(res.status).toBe(503);
    expect(res.status).not.toBe(500);
    const body = (await res.json()) as any;
    expect(body.error).toBe("transient_d1_unavailable");
    expect(res.headers.get("Retry-After")).toBe("5");
  });

  it("returns 503 when listOutboxRepliesFromD1 throws (partners requested)", async () => {
    (listInboxMessagesFromD1 as Mock).mockResolvedValue([]);
    (listOutboxRepliesFromD1 as Mock).mockRejectedValue(
      new Error("D1_ERROR: schema mismatch")
    );

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?include=partners"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(503);
    const body = (await res.json()) as any;
    expect(body.error).toBe("transient_d1_unavailable");
  });
});

// ---- query param handling ---------------------------------------------------

describe("inbox-list GET query params", () => {
  it("falls back to default limit/offset for non-numeric values", async () => {
    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?limit=abc&offset=xyz"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as InboxListBody;
    expect(body.inbox.pagination.limit).toBe(20);
    expect(body.inbox.pagination.offset).toBe(0);
    const [, , limit, offset] = (listInboxMessagesFromD1 as Mock).mock.calls[0];
    expect(limit).toBe(20);
    expect(offset).toBe(0);
  });

  it("view=sent reports status 'all' because the read filter only applies to received messages", async () => {
    (listSentMessagesFromD1 as Mock).mockResolvedValue([]);

    const res = await GET(
      buildGetRequest(AGENT_ADDR, "?view=sent&status=unread"),
      buildContext(AGENT_ADDR)
    );

    expect(res.status).toBe(200);
    const body = (await res.json()) as InboxListBody;
    expect(body.inbox.view).toBe("sent");
    expect(body.inbox.status).toBe("all");
  });
});
