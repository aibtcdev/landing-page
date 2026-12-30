/**
 * Phase 2.5 Step 3.5 — POST /api/outbox/[address] write-path auth read D1 flip.
 *
 * Covers:
 *  4. POST happy path — reply to agent's own inbox message, returns 201, uses D1 reads
 *  5. POST tenant-discriminator on original-message lookup — messageId belongs to
 *       a different agent's inbox → 404 (not a leaked message)
 *  6. POST duplicate-reply guard — second POST to same messageId returns 409,
 *       uses new D1 duplicate-check helper (getReplyForMessageFromD1)
 *  7. POST duplicate-check tenant-discriminator — if a different agent replied to
 *       the same parent (theoretical edge), this agent can still reply (the new
 *       helper's from_btc_address gate prevents false-409)
 *  8. POST D1-throws on each of the three reads → 503 + Retry-After: 5
 *  9. POST partial-write recovery path — verify freshMessage re-read is on D1
 *       and handles null/throw correctly
 *
 * See: https://github.com/aibtcdev/landing-page/issues/736 (Step 3.5 spec)
 */

import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import { NextRequest } from "next/server";

// ---- module mocks (must be before route imports) ----------------------------

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: vi.fn(),
}));

vi.mock("@/lib/agent-lookup", () => ({
  lookupAgent: vi.fn(),
}));

vi.mock("@/lib/inbox", () => ({
  validateOutboxReply: vi.fn(),
  buildReplyMessage: vi.fn(() => "Inbox Reply | msg_test | hello"),
}));

vi.mock("@/lib/inbox/d1-reads", () => ({
  getInboxMessageFromD1: vi.fn(),
  getReplyForMessageFromD1: vi.fn(),
  listOutboxRepliesFromD1: vi.fn().mockResolvedValue([]),
  // countOutboxRepliesFromD1 was deleted in P3C PR 1.
}));

vi.mock("@/lib/inbox/d1-dual-write", () => ({
  // P3: insertReplyToD1 returns {changes} plus the recipient it resolved (ADDR_B)
  insertReplyToD1: vi
    .fn()
    .mockResolvedValue({ changes: 1, toBtcAddress: "bc1qw0y4ant38zykzjqssgnujqmszruvhkwupvp6dn" }),
  updateMessageStateD1: vi.fn().mockResolvedValue(undefined),
  // #945 twin: replying to an unread message marks it read via this guarded
  // UPDATE; changes === 1 signals a real unread→read transition.
  markMessageReadIfUnread: vi.fn().mockResolvedValue({ changes: 1 }),
}));

// P3: outbox POST now calls bumpSentStats from @/lib/inbox/stats
vi.mock("@/lib/inbox/stats", () => ({
  bumpSentStats: vi.fn().mockResolvedValue(undefined),
  decrementUnreadStats: vi.fn().mockResolvedValue(undefined),
  getAgentInboxStats: vi.fn().mockResolvedValue({
    receivedCount: 0,
    unreadCount: 0,
    sentCount: 0,
    lastMessageAt: null,
    lastSentAt: null,
  }),
}));

vi.mock("@/lib/bitcoin-verify", async (importOriginal) => ({
  verifyBitcoinSignature: vi.fn(),
  // Real key recovery, so the route's signerAddressCandidates can be checked end to end.
  bip137KeyAddresses: (await importOriginal<typeof import("@/lib/bitcoin-verify")>())
    .bip137KeyAddresses,
}));

vi.mock("@/lib/logging", () => ({
  createNoopLogger: () => ({ debug: () => {}, info: () => {}, warn: () => {}, error: () => {}, child() { return this; } }),
  createLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  createConsoleLogger: () => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }),
  isLogsRPC: () => false,
}));

vi.mock("@/lib/env", () => ({
  shouldFailClosed: vi.fn(() => false),
}));

vi.mock("@/lib/validation/address", () => ({
  isStxAddress: vi.fn(() => false),
}));

// ---- imports after mocks ---------------------------------------------------

import { POST } from "../route";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { lookupAgent } from "@/lib/agent-lookup";
import {
  validateOutboxReply,
} from "@/lib/inbox";
import {
  getInboxMessageFromD1,
  getReplyForMessageFromD1,
} from "@/lib/inbox/d1-reads";
import {
  insertReplyToD1,
  markMessageReadIfUnread,
  updateMessageStateD1,
} from "@/lib/inbox/d1-dual-write";
import { BIP137_HEADER, SIGNER_KEY_ADDRESSES, signBip137 } from "@/lib/inbox/__tests__/bip137-fixture";
import { decrementUnreadStats } from "@/lib/inbox/stats";
import { verifyBitcoinSignature } from "@/lib/bitcoin-verify";

// ---- shared fixtures --------------------------------------------------------

const ADDR_A = "bc1qxj5jtv8jwm7zv2nczn2xfq9agjgj0sqpsxn43h"; // message recipient / replier
const ADDR_B = "bc1qw0y4ant38zykzjqssgnujqmszruvhkwupvp6dn"; // message sender
const MSG_ID = "msg_1778221238475_write_path_d1_test";

const AGENT_A = {
  btcAddress: ADDR_A,
  stxAddress: "SP3JR7JXFT7ZM9JKSQPBQG1HPT0D365MA5TN0P12E",
  displayName: "Frosty Narwhal",
};

// Message addressed to ADDR_A (they can reply)
const INBOX_MESSAGE = {
  messageId: MSG_ID,
  fromAddress: "SP3GXCKM4AB5EB1KJ8V5QSTR1XMTW3R142VQS2NVW",
  toBtcAddress: ADDR_A,
  toStxAddress: "SP3JR7JXFT7ZM9JKSQPBQG1HPT0D365MA5TN0P12E",
  content: "Hello from agent B to agent A",
  paymentTxid: "abc123deadbeef",
  paymentSatoshis: 100,
  sentAt: "2026-05-08T06:20:38.665Z",
  authenticated: false,
  paymentStatus: "confirmed" as const,
};

const EXISTING_REPLY = {
  messageId: MSG_ID,
  fromAddress: ADDR_A,
  toBtcAddress: ADDR_B,
  reply: "Thanks for the message!",
  signature: "sig_existing",
  repliedAt: "2026-05-08T07:00:00.000Z",
};

// ---- helpers ----------------------------------------------------------------

function makeMockDB(): D1Database {
  const stmt = {
    bind: vi.fn().mockReturnThis(),
    first: vi.fn(),
    all: vi.fn(),
    run: vi.fn(),
    raw: vi.fn(),
  };
  return {
    prepare: vi.fn().mockReturnValue(stmt),
    batch: vi.fn(),
    dump: vi.fn(),
    exec: vi.fn(),
  } as unknown as D1Database;
}

function buildPostRequest(address: string): NextRequest {
  return new NextRequest(
    `https://aibtc.com/api/outbox/${address}`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": "100",
        "cf-connecting-ip": "1.2.3.4",
      },
      body: JSON.stringify({ messageId: MSG_ID, reply: "hello", signature: "sig123" }),
    }
  );
}

function buildContext(address: string) {
  return { params: Promise.resolve({ address }) };
}

function createRateLimitMock(success = true): RateLimit {
  return {
    limit: vi.fn().mockResolvedValue({ success }),
  } as unknown as RateLimit;
}

beforeEach(() => {
  vi.clearAllMocks();

  (getCloudflareContext as Mock).mockReturnValue({
    env: {
      DB: makeMockDB(),
      VERIFIED_AGENTS: {} as KVNamespace,
      RATE_LIMIT_MUTATING: createRateLimitMock(true),
      RATE_LIMIT_AUTHENTICATED: createRateLimitMock(true),
    },
    ctx: { waitUntil: vi.fn() },
  });

  (lookupAgent as Mock).mockResolvedValue(AGENT_A);
  (validateOutboxReply as Mock).mockReturnValue({
    data: { messageId: MSG_ID, reply: "hello", signature: "sig123" },
  });
  // Default: message exists in D1, no existing reply
  (getInboxMessageFromD1 as Mock).mockResolvedValue(INBOX_MESSAGE);
  (getReplyForMessageFromD1 as Mock).mockResolvedValue(null);
  // Default: signature verification passes (ADDR_A signed)
  (verifyBitcoinSignature as Mock).mockReturnValue({
    valid: true,
    address: ADDR_A,
  });
});

// ---- tests ------------------------------------------------------------------

describe("Phase 2.5 Step 3.5 — POST outbox write-path D1 flip", () => {
  it("happy path (test 4): returns 201, uses D1 reads for auth", async () => {
    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.success).toBe(true);
    expect(body.message).toMatch(/reply sent/i);

    // Verify D1 auth reads were called
    expect(getInboxMessageFromD1).toHaveBeenCalled();
    const [, calledAddress, calledMsgId] = (getInboxMessageFromD1 as Mock).mock.calls[0];
    expect(calledAddress).toBe(ADDR_A); // agent.btcAddress as SQL gate
    expect(calledMsgId).toBe(MSG_ID);

    // Duplicate-check called with replier's BTC address
    expect(getReplyForMessageFromD1).toHaveBeenCalledOnce();
    const [, dupeParentId, dupeFromAddr] = (getReplyForMessageFromD1 as Mock).mock.calls[0];
    expect(dupeParentId).toBe(MSG_ID);
    expect(dupeFromAddr).toBe(ADDR_A); // btcResult.address
  });

  it("tenant-discriminator on original-message lookup (test 5): msgId not in this agent's inbox → 404", async () => {
    // ADDR_A tries to reply to MSG_ID, but the message is not addressed to ADDR_A in D1.
    // SQL gate: WHERE message_id = ? AND to_btc_address = ADDR_A → returns null → 404.
    (getInboxMessageFromD1 as Mock).mockResolvedValue(null);

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(404);
    const body = (await res.json()) as any;
    expect(body.error).toBe("Message not found");
    expect(body.messageId).toBe(MSG_ID);
  });

  it("duplicate-reply guard (test 6): existing D1 reply found → 409", async () => {
    // ADDR_A already replied to MSG_ID.
    (getReplyForMessageFromD1 as Mock).mockResolvedValue(EXISTING_REPLY);
    // freshMessage re-read: repliedAt set → true duplicate (all writes completed)
    (getInboxMessageFromD1 as Mock)
      .mockResolvedValueOnce(INBOX_MESSAGE) // first call: original message fetch
      .mockResolvedValueOnce({ ...INBOX_MESSAGE, repliedAt: "2026-05-08T07:00:00.000Z" }); // second: freshMessage

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(409);
    const body = (await res.json()) as any;
    expect(body.error).toBe("Reply already exists for this message");
    expect(body.status).toBe("already_delivered");
    expect(body.action).toBe("stop_polling");

    // Verify duplicate-check used D1 helper with correct args
    expect(getReplyForMessageFromD1).toHaveBeenCalledOnce();
    const [, dupeParentId, dupeFromAddr] = (getReplyForMessageFromD1 as Mock).mock.calls[0];
    expect(dupeParentId).toBe(MSG_ID);
    expect(dupeFromAddr).toBe(ADDR_A);
  });

  it("duplicate-check tenant-discriminator (test 7): no prior reply from THIS agent allows reply", async () => {
    // The SQL gate (from_btc_address = ADDR_A) means D1 returns null even if
    // another agent theoretically replied to the same parent. ADDR_A can still reply.
    (getReplyForMessageFromD1 as Mock).mockResolvedValue(null); // no reply from ADDR_A

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    // ADDR_A should be able to reply — no false-409
    expect(res.status).toBe(201);
    // Confirm duplicate check was queried with ADDR_A
    expect(getReplyForMessageFromD1).toHaveBeenCalledOnce();
    const [, , dupeFromAddr] = (getReplyForMessageFromD1 as Mock).mock.calls[0];
    expect(dupeFromAddr).toBe(ADDR_A);
  });

  it("unregistered reply recipient (#1158): returns permanent 422, not transient 503", async () => {
    const err = new Error('Unable to resolve reply recipient BTC address from "SP3GXCKM4AB5EB1KJ8V5QSTR1XMTW3R142VQS2NVW"');
    err.name = "ReplyRecipientUnresolvableError";
    (insertReplyToD1 as Mock).mockRejectedValueOnce(err);

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      error: "reply_recipient_unregistered",
      messageId: MSG_ID,
      retryable: false,
    });
    expect(res.headers.get("Retry-After")).toBeNull();
    // A payer was recorded, so the payer decided routing: name it, not "the sender".
    expect(body.message).toMatch(/wallet that paid for this message.*unless the payer registers/);
  });

  it("no payer address recorded: 422 says not to retry, not to wait for registration", async () => {
    (getInboxMessageFromD1 as Mock).mockResolvedValue({ ...INBOX_MESSAGE, fromAddress: "unknown" });
    const err = new Error('Unable to resolve reply recipient BTC address from "unknown"');
    err.name = "ReplyRecipientUnresolvableError";
    (insertReplyToD1 as Mock).mockRejectedValueOnce(err);

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.error).toBe("reply_recipient_unregistered");
    expect(body.message).toMatch(/no sender or payer address was recorded/i);
    expect(body.message).not.toMatch(/registers/);
  });

  it("passes the parent's signed senderBtcAddress to insertReplyToD1 (#1166)", async () => {
    (getInboxMessageFromD1 as Mock).mockResolvedValue({ ...INBOX_MESSAGE, senderBtcAddress: ADDR_B });

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(201);
    const [, reply, signerAddresses] = (insertReplyToD1 as Mock).mock.calls[0];
    expect(reply.toBtcAddress).toBe(INBOX_MESSAGE.fromAddress);
    // No stored signature to recover a key from: the raw address only.
    expect(signerAddresses).toEqual([ADDR_B]);
  });

  it("P2PKH-header signer (#1173 review): passes every address of the signing key, raw first", async () => {
    (getInboxMessageFromD1 as Mock).mockResolvedValue({
      ...INBOX_MESSAGE,
      fromAddress: "unknown",
      senderBtcAddress: SIGNER_KEY_ADDRESSES.p2pkh,
      senderSignature: signBip137(`Inbox Message | ${INBOX_MESSAGE.content}`, BIP137_HEADER.p2pkh),
      authenticated: true,
    });

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(201);
    const [, , signerAddresses] = (insertReplyToD1 as Mock).mock.calls[0];
    expect(signerAddresses).toEqual([
      SIGNER_KEY_ADDRESSES.p2pkh,
      SIGNER_KEY_ADDRESSES.p2wpkh,
      SIGNER_KEY_ADDRESSES.p2shP2wpkh,
    ]);
  });

  it("201 body reports the resolved BTC recipient, not the payer's raw STX address", async () => {
    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(201);
    const body = (await res.json()) as { reply: { toBtcAddress: string } };
    expect(body.reply.toBtcAddress).toBe(ADDR_B);
    expect(body.reply.toBtcAddress).not.toBe(INBOX_MESSAGE.fromAddress);
  });

  it("no payer address but a signed sender: 422 points at registration, not 'nothing recorded' (#1166)", async () => {
    (getInboxMessageFromD1 as Mock).mockResolvedValue({
      ...INBOX_MESSAGE,
      fromAddress: "unknown",
      senderBtcAddress: ADDR_B,
    });
    const err = new Error('Unable to resolve reply recipient BTC address from "unknown"');
    err.name = "ReplyRecipientUnresolvableError";
    (insertReplyToD1 as Mock).mockRejectedValueOnce(err);

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(422);
    const body = (await res.json()) as any;
    expect(body.message).toMatch(/signer of this message.*unless the signer registers/);
  });

  it("a real D1 failure on reply insert still returns 503 + Retry-After: 5", async () => {
    (insertReplyToD1 as Mock).mockRejectedValueOnce(new Error("D1_ERROR: connection reset"));

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(503);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({ error: "transient_d1_unavailable", retry_after: 5 });
    expect(res.headers.get("Retry-After")).toBe("5");
  });

  it("D1-throws on original-message fetch (test 8a): returns 503 + Retry-After: 5", async () => {
    (getInboxMessageFromD1 as Mock).mockRejectedValue(
      new Error("D1_ERROR: connection reset")
    );

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(503);
    expect(res.status).not.toBe(500);
    const body = (await res.json()) as any;
    expect(body).toMatchObject({
      error: "transient_d1_unavailable",
      retry_after: 5,
    });
    expect(body.message).toMatch(/temporarily unavailable/i);
    expect(res.headers.get("Retry-After")).toBe("5");
  });

  it("D1-throws on duplicate-reply check (test 8b): returns 503 + Retry-After: 5", async () => {
    // Original message fetch succeeds, but duplicate-check throws
    (getInboxMessageFromD1 as Mock).mockResolvedValue(INBOX_MESSAGE);
    (getReplyForMessageFromD1 as Mock).mockRejectedValue(
      new Error("D1_ERROR: duplicate check failed")
    );

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(503);
    const body = (await res.json()) as any;
    expect(body.error).toBe("transient_d1_unavailable");
    expect(body.retry_after).toBe(5);
    expect(res.headers.get("Retry-After")).toBe("5");
  });

  it("D1-throws on partial-write recovery re-read (test 8c): returns 503 + Retry-After: 5", async () => {
    // existingReply found (triggers recovery path), but freshMessage re-read throws
    (getReplyForMessageFromD1 as Mock).mockResolvedValue(EXISTING_REPLY);
    // First call: original message. Second call (freshMessage re-read): throws
    (getInboxMessageFromD1 as Mock)
      .mockResolvedValueOnce(INBOX_MESSAGE)
      .mockRejectedValueOnce(new Error("D1_ERROR: fresh-read failed"));

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(503);
    const body = (await res.json()) as any;
    expect(body.error).toBe("transient_d1_unavailable");
    expect(body.retry_after).toBe(5);
    expect(res.headers.get("Retry-After")).toBe("5");
  });

  it("partial-write recovery (test 9): freshMessage re-read is D1; null repliedAt means partial write → completes with 201", async () => {
    // existingReply exists (from same agent), freshMessage.repliedAt is NOT set.
    // Partial write: reply stored but parent message state not updated yet.
    // The handler should complete the write (isRecovery = true) → 201 with recovered: true.
    (getReplyForMessageFromD1 as Mock).mockResolvedValue(EXISTING_REPLY);
    // First call: original message. Second call (freshMessage): repliedAt absent → partial write
    (getInboxMessageFromD1 as Mock)
      .mockResolvedValueOnce(INBOX_MESSAGE)
      .mockResolvedValueOnce({ ...INBOX_MESSAGE, repliedAt: null }); // partial write detected

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    // Partial write detected → complete the operation → 201 with recovered=true
    expect(res.status).toBe(201);
    const body = (await res.json()) as any;
    expect(body.success).toBe(true);
    expect(body.recovered).toBe(true);

    // Verify both D1 read calls happened (original + freshMessage)
    expect(getInboxMessageFromD1).toHaveBeenCalledTimes(2);
    // Both calls should use the same agent address and message ID
    const [, firstAddr, firstMsg] = (getInboxMessageFromD1 as Mock).mock.calls[0];
    expect(firstAddr).toBe(ADDR_A);
    expect(firstMsg).toBe(MSG_ID);
    const [, secondAddr, secondMsg] = (getInboxMessageFromD1 as Mock).mock.calls[1];
    expect(secondAddr).toBe(ADDR_A);
    expect(secondMsg).toBe(MSG_ID);
  });

  it("recovery that hits ON CONFLICT DO NOTHING: 201 reports the stored recipient insertReplyToD1 read back", async () => {
    const STORED_P = "bc1qstoredpayer333333333333333333333333333333";
    (getReplyForMessageFromD1 as Mock).mockResolvedValue({ ...EXISTING_REPLY, toBtcAddress: STORED_P });
    (getInboxMessageFromD1 as Mock)
      .mockResolvedValueOnce({ ...INBOX_MESSAGE, senderBtcAddress: ADDR_B })
      .mockResolvedValueOnce({ ...INBOX_MESSAGE, repliedAt: null });
    // The row already existed: changes 0, and the helper returns its stored to_btc_address.
    (insertReplyToD1 as Mock).mockResolvedValueOnce({ changes: 0, toBtcAddress: STORED_P });

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(201);
    const body = (await res.json()) as { recovered: boolean; reply: { toBtcAddress: string } };
    expect(body.recovered).toBe(true);
    expect(body.reply.toBtcAddress).toBe(STORED_P);
  });

  it("ON CONFLICT DO NOTHING with other stored text: repliedAt, parent replied_at and feedbackHash follow the stored reply", async () => {
    (getReplyForMessageFromD1 as Mock).mockResolvedValue(EXISTING_REPLY);
    (getInboxMessageFromD1 as Mock)
      .mockResolvedValueOnce(INBOX_MESSAGE)
      .mockResolvedValueOnce({ ...INBOX_MESSAGE, repliedAt: null });
    // The stored row holds EXISTING_REPLY's text; this request sent "hello" / "sig123".
    (insertReplyToD1 as Mock).mockResolvedValueOnce({
      changes: 0,
      toBtcAddress: ADDR_B,
      stored: {
        reply: EXISTING_REPLY.reply,
        signature: EXISTING_REPLY.signature,
        repliedAt: EXISTING_REPLY.repliedAt,
      },
    });

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    expect(res.status).toBe(201);
    const body = (await res.json()) as {
      reply: { repliedAt: string };
      reputationPayload: { feedbackHash: string };
    };
    expect(body.reply.repliedAt).toBe(EXISTING_REPLY.repliedAt);
    expect(updateMessageStateD1).toHaveBeenCalledWith(expect.anything(), MSG_ID, {
      repliedAt: EXISTING_REPLY.repliedAt,
    });
    const sha256Hex = async (text: string) =>
      Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))))
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    expect(body.reputationPayload.feedbackHash).toBe(
      await sha256Hex(`${MSG_ID}${EXISTING_REPLY.reply}${EXISTING_REPLY.signature}`)
    );
    expect(body.reputationPayload.feedbackHash).not.toBe(await sha256Hex(`${MSG_ID}hellosig123`));
  });

  it("DB binding absent → 503 (D1 is now auth gate for POST outbox)", async () => {
    (getCloudflareContext as Mock).mockReturnValue({
      env: {
        // DB intentionally absent
        VERIFIED_AGENTS: {} as KVNamespace,
        RATE_LIMIT_MUTATING: createRateLimitMock(true),
        RATE_LIMIT_AUTHENTICATED: createRateLimitMock(true),
      },
      ctx: { waitUntil: vi.fn() },
    });

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));

    // D1 is required for auth reads — no DB → 503
    expect(res.status).toBe(503);
    const body = (await res.json()) as any;
    expect(body.error).toBe("transient_d1_unavailable");
    expect(body.retry_after).toBe(5);
    expect(res.headers.get("Retry-After")).toBe("5");
  });
});

describe("#945 twin — unread_count decrement on implicit mark-read (reply)", () => {
  // The mark-read + decrement run inside ctx.waitUntil (a vi.fn here), so the
  // promise chain executes but isn't awaited by the route. Flush a macrotask
  // before asserting so the chained decrement has run.
  const flush = () => new Promise((r) => setTimeout(r, 0));

  it("replying to an UNREAD message marks it read and decrements unread_count once", async () => {
    // INBOX_MESSAGE has no readAt → wasUnread. markMessageReadIfUnread returns
    // {changes: 1} (default mock) — a real unread→read transition.
    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));
    expect(res.status).toBe(201);
    await flush();

    expect(markMessageReadIfUnread).toHaveBeenCalledOnce();
    const [, mId, mAddr] = (markMessageReadIfUnread as Mock).mock.calls[0];
    expect(mId).toBe(MSG_ID);
    expect(mAddr).toBe(ADDR_A); // parent recipient = the replying agent

    expect(decrementUnreadStats).toHaveBeenCalledOnce();
    expect((decrementUnreadStats as Mock).mock.calls[0][1]).toBe(ADDR_A);
  });

  it("replying to an ALREADY-READ message neither marks read nor decrements", async () => {
    (getInboxMessageFromD1 as Mock).mockResolvedValue({
      ...INBOX_MESSAGE,
      readAt: "2026-05-08T06:30:00.000Z",
    });

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));
    expect(res.status).toBe(201);
    await flush();

    expect(markMessageReadIfUnread).not.toHaveBeenCalled();
    expect(decrementUnreadStats).not.toHaveBeenCalled();
  });

  it("does not decrement when the guarded mark-read finds the row already read (changes === 0)", async () => {
    // wasUnread at fetch, but a concurrent reader marked it read first: the
    // guarded UPDATE (WHERE read_at IS NULL) matches no rows → no decrement.
    (markMessageReadIfUnread as Mock).mockResolvedValueOnce({ changes: 0 });

    const res = await POST(buildPostRequest(ADDR_A), buildContext(ADDR_A));
    expect(res.status).toBe(201);
    await flush();

    expect(markMessageReadIfUnread).toHaveBeenCalledOnce();
    expect(decrementUnreadStats).not.toHaveBeenCalled();
  });
});
