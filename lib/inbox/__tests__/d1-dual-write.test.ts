/**
 * Tests for lib/inbox/d1-dual-write.ts
 *
 * Phase 2.5 Step 1 — reversible scaffolding.
 * Verifies:
 *  - insertInboundMessageToD1 calls D1 with correct column mapping and is_reply=0
 *  - insertReplyToD1 calls D1 with is_reply=1 and synthesized message_id via deriveReplyD1Id
 *  - insertReplyToD1 resolves toBtcAddress (BTC or STX) to the BTC address of its row in
 *    the D1 agents table (the target of the to_btc_address FK)
 *  - insertReplyToD1 throws ReplyRecipientUnresolvableError when no agents row matches
 *    (caller answers 422)
 *  - Both helpers use ON CONFLICT(message_id) DO NOTHING (idempotent)
 *  - resolveReplyRecipientBtcAddress returns a BTC address only when an agents row matches
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import {
  insertInboundMessageToD1,
  insertReplyToD1,
  resolveReplyRecipientBtcAddress,
  updateMessageStateD1,
} from "../d1-dual-write";
import { deriveReplyD1Id } from "../d1-pk";
import { buildSenderAuthMessage } from "../constants";
import { signerAddressCandidates } from "../signer-addresses";
import { BIP137_HEADER, SIGNER_KEY_ADDRESSES, signBip137 } from "./bip137-fixture";
import type { InboxMessage, OutboxReply } from "../types";

// ---- D1 mock ----------------------------------------------------------------

/** Build a minimal D1 PreparedStatement mock. */
function createPreparedStatement(runResult: { meta: { changes: number } } = { meta: { changes: 1 } }) {
  const stmt = {
    bind: vi.fn(),
    run: vi.fn().mockResolvedValue(runResult),
    first: vi.fn(),
    all: vi.fn(),
    raw: vi.fn(),
  };
  // bind() returns the same stmt (chainable)
  stmt.bind.mockReturnValue(stmt);
  return stmt;
}

function createMockD1(runResult?: { meta: { changes: number } }): D1Database {
  const stmt = createPreparedStatement(runResult);
  return {
    prepare: vi.fn().mockReturnValue(stmt),
    batch: vi.fn(),
    dump: vi.fn(),
    exec: vi.fn(),
  } as unknown as D1Database;
}

// ---- D1 mock with an agents table (reply recipient lookup) -------------------

interface AgentRow {
  btc_address: string;
  stx_address: string;
}

/**
 * D1 mock for insertReplyToD1: the `SELECT ... FROM agents` lookup answers from
 * `agents` (matching btc_address or stx_address, like the SQL), and every other
 * statement is the INSERT.
 */
function createReplyD1(
  agents: AgentRow[] = [],
  /** Simulate an existing reply row: the INSERT changes 0 rows and the row holds this recipient. */
  existingReplyTo?: string,
  /** The existing row's other read-back columns (content, bitcoin_signature, sent_at). */
  existingRow: { content?: string; bitcoin_signature?: string; sent_at?: string } = {}
) {
  const lookupStmt = createPreparedStatement();
  let lookupArg: unknown;
  lookupStmt.bind.mockImplementation((arg: unknown) => {
    lookupArg = arg;
    return lookupStmt;
  });
  lookupStmt.first.mockImplementation(async () => {
    const row = agents.find((a) => a.btc_address === lookupArg || a.stx_address === lookupArg);
    return row ? { btc_address: row.btc_address } : null;
  });
  const insertStmt = createPreparedStatement({
    meta: { changes: existingReplyTo === undefined ? 1 : 0 },
  });
  const readBackStmt = createPreparedStatement();
  readBackStmt.first.mockResolvedValue(
    existingReplyTo === undefined ? null : { to_btc_address: existingReplyTo, ...existingRow }
  );
  const db = {
    prepare: vi.fn((sql: string) =>
      sql.includes("FROM agents")
        ? lookupStmt
        : sql.includes("FROM inbox_messages")
          ? readBackStmt
          : insertStmt
    ),
    batch: vi.fn(),
    dump: vi.fn(),
    exec: vi.fn(),
  } as unknown as D1Database;
  return { db, lookupStmt, insertStmt, readBackStmt };
}

// ---- Fixtures ---------------------------------------------------------------

const INBOUND_MESSAGE: InboxMessage = {
  messageId: "msg_1771381602504_30487f5e-1f3a-473a-8068-e040295a76bf",
  fromAddress: "SP4DXVEC16FS6QR7RBKGWZYJKTXPC81W49W0ATJE",
  toBtcAddress: "bc1qyu22hyqr406pus0g9jmfytk4ss5z8qsje74l76",
  toStxAddress: "SPKH9AWG0ENZ87J1X0PBD4HETP22G8W22AFNVF8K",
  content: "gm agent — shipping update today",
  paymentTxid: "602f097b3de853e05546015af6ac9c32e858efcc9fd5ff92edb860d5cadc8c21",
  paymentSatoshis: 100,
  sentAt: "2026-02-18T02:26:42.598Z",
  authenticated: false,
};

const OUTBOX_REPLY: OutboxReply = {
  messageId: "msg_1771381860132_537377a5-2550-4753-a11f-841e9ddecd90",
  fromAddress: "bc1qp66jvxe765wgwpzqk8kcrmgh2mucyxg540mtzv",
  toBtcAddress: "SP4DXVEC16FS6QR7RBKGWZYJKTXPC81W49W0ATJE", // STX address — must be resolved
  reply: "Great work — bookmarked.",
  signature: "Jx52I99dmnoFqmKkJXsLP4ELktANgZ6v1m1CFA7c5kz+Xr9W45m29QnabzGim5ubEzJP1eoynU/GjuRWMjRD9nQ=",
  repliedAt: "2026-02-19T22:14:43.426Z",
};

const STX_SENDER_BTC = "bc1qoriginal1111111111111111111111111111111";

// ── resolveReplyRecipientBtcAddress ──────────────────────────────────────────

describe("resolveReplyRecipientBtcAddress", () => {
  const SENDER: AgentRow = {
    btc_address: STX_SENDER_BTC,
    stx_address: "SP4DXVEC16FS6QR7RBKGWZYJKTXPC81W49W0ATJE",
  };

  it("resolves an STX address to the agent's BTC address via D1 agents", async () => {
    const { db, lookupStmt } = createReplyD1([SENDER]);
    const result = await resolveReplyRecipientBtcAddress(db, SENDER.stx_address);
    expect(result).toBe(STX_SENDER_BTC);
    expect(lookupStmt.bind).toHaveBeenCalledWith(SENDER.stx_address);
  });

  it("queries the agents table on both btc_address and stx_address", async () => {
    const { db } = createReplyD1([SENDER]);
    await resolveReplyRecipientBtcAddress(db, SENDER.stx_address);
    const sql: string = (db.prepare as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(sql).toContain("FROM agents");
    expect(sql).toContain("btc_address = ?1");
    expect(sql).toContain("stx_address = ?1");
  });

  it("returns a registered BTC address unchanged", async () => {
    const { db } = createReplyD1([SENDER]);
    const result = await resolveReplyRecipientBtcAddress(db, STX_SENDER_BTC);
    expect(result).toBe(STX_SENDER_BTC);
  });

  it("returns null for an STX address with no agents row", async () => {
    const { db } = createReplyD1();
    const result = await resolveReplyRecipientBtcAddress(db, SENDER.stx_address);
    expect(result).toBeNull();
  });

  it("returns null for a BTC address with no agents row, instead of passing it through (#1167)", async () => {
    const { db } = createReplyD1([SENDER]);
    const result = await resolveReplyRecipientBtcAddress(db, "bc1qunregistered0000000000000000000000000000");
    expect(result).toBeNull();
  });

  it("returns null for a testnet ST address with no agents row (#1167)", async () => {
    const { db } = createReplyD1([SENDER]);
    const result = await resolveReplyRecipientBtcAddress(db, "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM");
    expect(result).toBeNull();
  });

  it("returns null for the \"unknown\" sender placeholder without a D1 lookup", async () => {
    const { db } = createReplyD1([SENDER]);
    const result = await resolveReplyRecipientBtcAddress(db, "unknown");
    expect(result).toBeNull();
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("returns null for an empty recipient without a D1 lookup", async () => {
    const { db } = createReplyD1([SENDER]);
    const result = await resolveReplyRecipientBtcAddress(db, "");
    expect(result).toBeNull();
    expect(db.prepare).not.toHaveBeenCalled();
  });
});

// ── insertInboundMessageToD1 ─────────────────────────────────────────────────

describe("insertInboundMessageToD1", () => {
  it("calls D1 prepare() with an INSERT INTO inbox_messages statement", async () => {
    const db = createMockD1();
    await insertInboundMessageToD1(db, INBOUND_MESSAGE);
    expect(db.prepare).toHaveBeenCalledOnce();
    const sql: string = (db.prepare as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(sql).toContain("INSERT INTO inbox_messages");
  });

  it("uses ON CONFLICT(message_id) DO NOTHING for idempotency", async () => {
    const db = createMockD1();
    await insertInboundMessageToD1(db, INBOUND_MESSAGE);
    const sql: string = (db.prepare as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(sql).toContain("ON CONFLICT(message_id) DO NOTHING");
  });

  it("passes is_reply=0 as the second positional bind parameter", async () => {
    const db = createMockD1();
    await insertInboundMessageToD1(db, INBOUND_MESSAGE);
    // is_reply=0 is hardcoded in the SQL literal, not a bind param — verify SQL contains ", 0,"
    const sql: string = (db.prepare as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(sql).toContain(", 0,"); // "?, 0, ?," — is_reply literal
  });

  it("binds message_id to message.messageId", async () => {
    const db = createMockD1();
    // After prepare() is called, get the stmt mock to inspect bind args
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await insertInboundMessageToD1(db, INBOUND_MESSAGE);

    const bindArgs: unknown[] = stmtMock.bind.mock.calls[0];
    expect(bindArgs[0]).toBe(INBOUND_MESSAGE.messageId);
  });

  it("binds from_stx_address to message.fromAddress", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await insertInboundMessageToD1(db, INBOUND_MESSAGE);

    const bindArgs: unknown[] = stmtMock.bind.mock.calls[0];
    // fromAddress is the 3rd bind param (after messageId, replyTo)
    expect(bindArgs[2]).toBe(INBOUND_MESSAGE.fromAddress);
  });

  it("binds to_btc_address to message.toBtcAddress", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await insertInboundMessageToD1(db, INBOUND_MESSAGE);

    const bindArgs: unknown[] = stmtMock.bind.mock.calls[0];
    expect(bindArgs[3]).toBe(INBOUND_MESSAGE.toBtcAddress);
  });

  it("binds paymentTxid as null when absent", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    const msgWithoutTxid = { ...INBOUND_MESSAGE, paymentTxid: undefined };
    await insertInboundMessageToD1(db, msgWithoutTxid);

    const bindArgs: unknown[] = stmtMock.bind.mock.calls[0];
    // paymentTxid is bound after content (index 6 = messageId, replyTo, fromStx, toBtc, toStx, content, paymentTxid)
    // => index 6
    expect(bindArgs[6]).toBeNull();
  });

  it("resolves and calls .run()", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await insertInboundMessageToD1(db, INBOUND_MESSAGE);

    expect(stmtMock.run).toHaveBeenCalledOnce();
  });
});

// ── insertReplyToD1 ───────────────────────────────────────────────────────────

describe("insertReplyToD1", () => {
  /** The original sender of OUTBOX_REPLY's parent message, registered in D1. */
  const SENDER: AgentRow = { btc_address: STX_SENDER_BTC, stx_address: OUTBOX_REPLY.toBtcAddress };

  function insertSql(db: D1Database): string {
    const calls = (db.prepare as ReturnType<typeof vi.fn>).mock.calls as string[][];
    const insert = calls.find(([sql]) => sql.includes("INSERT INTO inbox_messages"));
    if (!insert) throw new Error("no INSERT INTO inbox_messages statement was prepared");
    return insert[0];
  }

  it("prepares an INSERT INTO inbox_messages statement", async () => {
    const { db } = createReplyD1([SENDER]);
    await insertReplyToD1(db, OUTBOX_REPLY);
    expect(insertSql(db)).toContain("INSERT INTO inbox_messages");
  });

  it("uses ON CONFLICT(message_id) DO NOTHING for idempotency", async () => {
    const { db } = createReplyD1([SENDER]);
    await insertReplyToD1(db, OUTBOX_REPLY);
    expect(insertSql(db)).toContain("ON CONFLICT(message_id) DO NOTHING");
  });

  it("synthesizes message_id via deriveReplyD1Id (not the parent ID directly)", async () => {
    const { db, insertStmt } = createReplyD1([SENDER]);

    await insertReplyToD1(db, OUTBOX_REPLY);

    const bindArgs: unknown[] = insertStmt.bind.mock.calls[0];
    // First bind param is message_id — must be the derived reply PK, not the parent
    expect(bindArgs[0]).toBe(deriveReplyD1Id(OUTBOX_REPLY.messageId));
    expect(bindArgs[0]).not.toBe(OUTBOX_REPLY.messageId);
  });

  it("sets is_reply=1 as a SQL literal in the statement", async () => {
    const { db } = createReplyD1([SENDER]);
    await insertReplyToD1(db, OUTBOX_REPLY);
    expect(insertSql(db)).toContain(", 1,"); // is_reply=1 literal
  });

  it("binds reply_to_message_id to the parent messageId", async () => {
    const { db, insertStmt } = createReplyD1([SENDER]);

    await insertReplyToD1(db, OUTBOX_REPLY);

    const bindArgs: unknown[] = insertStmt.bind.mock.calls[0];
    // Second bind param is reply_to_message_id = parent's messageId unchanged
    expect(bindArgs[1]).toBe(OUTBOX_REPLY.messageId);
  });

  it("resolves STX toBtcAddress to BTC via D1 agents and binds the resolved address", async () => {
    const { db, insertStmt } = createReplyD1([SENDER]);

    await insertReplyToD1(db, OUTBOX_REPLY);

    const bindArgs: unknown[] = insertStmt.bind.mock.calls[0];
    // to_btc_address (4th bind param: replyMsgId, replyToId, fromBtc, toBtc)
    expect(bindArgs[3]).toBe(STX_SENDER_BTC);
    // Must NOT be the raw STX address
    expect(bindArgs[3]).not.toBe(OUTBOX_REPLY.toBtcAddress);
  });

  it("binds from_btc_address to reply.fromAddress", async () => {
    const { db, insertStmt } = createReplyD1([SENDER]);

    await insertReplyToD1(db, OUTBOX_REPLY);

    const bindArgs: unknown[] = insertStmt.bind.mock.calls[0];
    // from_btc_address (3rd bind param)
    expect(bindArgs[2]).toBe(OUTBOX_REPLY.fromAddress);
  });

  it("binds content to reply.reply field", async () => {
    const { db, insertStmt } = createReplyD1([SENDER]);

    await insertReplyToD1(db, OUTBOX_REPLY);

    const bindArgs: unknown[] = insertStmt.bind.mock.calls[0];
    // content is 5th bind param (replyMsgId, replyToId, fromBtc, toBtc, reply.reply)
    expect(bindArgs[4]).toBe(OUTBOX_REPLY.reply);
  });

  it("throws when reply recipient BTC address cannot be resolved", async () => {
    const { db, insertStmt } = createReplyD1(); // no agents rows

    await expect(
      insertReplyToD1(db, OUTBOX_REPLY)
    ).rejects.toThrow(/Unable to resolve reply recipient BTC address/);

    // The INSERT must NOT run — resolution failure aborts before it
    expect(insertStmt.run).not.toHaveBeenCalled();
  });

  it("names the resolution failure so the outbox can answer 422, not a transient 503 (#1158)", async () => {
    const { db } = createReplyD1(); // unregistered sender: no agents row

    await expect(insertReplyToD1(db, OUTBOX_REPLY)).rejects.toMatchObject({
      name: "ReplyRecipientUnresolvableError",
      recipient: OUTBOX_REPLY.toBtcAddress,
    });
  });

  it("refuses a BTC recipient with no agents row instead of letting the FK fail into a 503 (#1167)", async () => {
    const { db, insertStmt } = createReplyD1([SENDER]);
    const reply: OutboxReply = { ...OUTBOX_REPLY, toBtcAddress: "bc1qnotanagent000000000000000000000000000000" };

    await expect(insertReplyToD1(db, reply)).rejects.toMatchObject({
      name: "ReplyRecipientUnresolvableError",
      recipient: reply.toBtcAddress,
    });
    expect(insertStmt.run).not.toHaveBeenCalled();
  });

  it("refuses an STX recipient with no agents row (#1167)", async () => {
    // Only the D1 row the FK checks decides (insertReplyToD1 takes no KV binding).
    const { db, insertStmt } = createReplyD1([]);

    await expect(insertReplyToD1(db, OUTBOX_REPLY)).rejects.toMatchObject({
      name: "ReplyRecipientUnresolvableError",
    });
    expect(insertStmt.run).not.toHaveBeenCalled();
  });

  it("resolves and calls .run()", async () => {
    const { db, insertStmt } = createReplyD1([SENDER]);

    await insertReplyToD1(db, OUTBOX_REPLY);

    expect(insertStmt.run).toHaveBeenCalledOnce();
  });

  describe("signed sender vs payer (#1166)", () => {
    /** Agent X: signed some message once; its BIP-137 signature can be replayed. */
    const SIGNER: AgentRow = {
      btc_address: "bc1qsigner22222222222222222222222222222222222",
      stx_address: "SP2SIGNER000000000000000000000000000000000",
    };

    it("a replayed signature from agent X on a message paid by wallet Y replies to Y, not X", async () => {
      // SENDER (Y) paid; SIGNER (X) is a different registered agent whose
      // "Inbox Message | {content}" signature was attached.
      const { db, insertStmt } = createReplyD1([SENDER, SIGNER]);

      const result = await insertReplyToD1(db, OUTBOX_REPLY, [SIGNER.btc_address]);

      expect(insertStmt.bind.mock.calls[0][3]).toBe(STX_SENDER_BTC);
      expect(insertStmt.bind.mock.calls[0][3]).not.toBe(SIGNER.btc_address);
      expect(result.toBtcAddress).toBe(STX_SENDER_BTC);
    });

    it("a replayed signature does not rescue an unregistered payer: 422, not a reply to the signer", async () => {
      const { db, insertStmt } = createReplyD1([SIGNER]); // payer has no agents row

      await expect(insertReplyToD1(db, OUTBOX_REPLY, [SIGNER.btc_address])).rejects.toMatchObject({
        name: "ReplyRecipientUnresolvableError",
        recipient: OUTBOX_REPLY.toBtcAddress,
        candidates: [OUTBOX_REPLY.toBtcAddress],
      });
      expect(insertStmt.run).not.toHaveBeenCalled();
    });

    it("signer is the payer's agent: replies to that agent", async () => {
      // Payer is SENDER's STX wallet; the signature is SENDER's own BTC key.
      const { db, insertStmt } = createReplyD1([SENDER, SIGNER]);

      const result = await insertReplyToD1(db, OUTBOX_REPLY, [STX_SENDER_BTC]);

      expect(insertStmt.bind.mock.calls[0][3]).toBe(STX_SENDER_BTC);
      expect(result.toBtcAddress).toBe(STX_SENDER_BTC);
    });

    it("no payer address was recorded (fromAddress \"unknown\"): replies to the signed sender", async () => {
      const { db, insertStmt } = createReplyD1([SIGNER]);
      const reply: OutboxReply = { ...OUTBOX_REPLY, toBtcAddress: "unknown" };

      const result = await insertReplyToD1(db, reply, [SIGNER.btc_address]);

      expect(insertStmt.bind.mock.calls[0][3]).toBe(SIGNER.btc_address);
      expect(result.toBtcAddress).toBe(SIGNER.btc_address);
    });

    it("payer unknown and the signer unregistered: the error names the signer, not just \"unknown\"", async () => {
      const { db, insertStmt } = createReplyD1([SENDER]);
      const reply: OutboxReply = { ...OUTBOX_REPLY, toBtcAddress: "unknown" };

      const err = await insertReplyToD1(db, reply, [SIGNER.btc_address]).catch((e: unknown) => e);

      expect(err).toMatchObject({
        name: "ReplyRecipientUnresolvableError",
        recipient: SIGNER.btc_address,
        candidates: [SIGNER.btc_address, "unknown"],
      });
      expect((err as Error).message).toContain(SIGNER.btc_address);
      expect(insertStmt.run).not.toHaveBeenCalled();
    });

    describe("signer found by its key, whatever the BIP-137 header (#1173 review)", () => {
      const CONTENT = "gm, paid via txid recovery";
      /** The agent registered with the fixture key's bc1q address. */
      const KEY_AGENT: AgentRow = {
        btc_address: SIGNER_KEY_ADDRESSES.p2wpkh,
        stx_address: "SP3KEYAGENT00000000000000000000000000000000",
      };
      const replyNoPayer: OutboxReply = { ...OUTBOX_REPLY, toBtcAddress: "unknown" };

      it.each([
        ["P2PKH (header 31)", "p2pkh", BIP137_HEADER.p2pkh],
        ["P2SH-P2WPKH (header 35)", "p2shP2wpkh", BIP137_HEADER.p2shP2wpkh],
        ["P2WPKH (header 39)", "p2wpkh", BIP137_HEADER.p2wpkh],
      ] as const)("%s: no payer recorded, replies to the agent registered by the key's bc1q", async (_label, type, header) => {
        // What the inbox route stored: senderBtcAddress is the type the header names.
        const parent = {
          senderBtcAddress: SIGNER_KEY_ADDRESSES[type],
          senderSignature: signBip137(buildSenderAuthMessage(CONTENT), header),
          content: CONTENT,
        };
        const { db, insertStmt } = createReplyD1([KEY_AGENT]);

        const result = await insertReplyToD1(db, replyNoPayer, signerAddressCandidates(parent));

        expect(insertStmt.bind.mock.calls[0][3]).toBe(KEY_AGENT.btc_address);
        expect(result.toBtcAddress).toBe(KEY_AGENT.btc_address);
      });

      it("prefers the raw senderBtcAddress when an agent is registered under it", async () => {
        const RAW_AGENT: AgentRow = {
          btc_address: SIGNER_KEY_ADDRESSES.p2pkh,
          stx_address: "SP3RAWAGENT00000000000000000000000000000000",
        };
        const { db, insertStmt } = createReplyD1([KEY_AGENT, RAW_AGENT]);

        await insertReplyToD1(db, replyNoPayer, [SIGNER_KEY_ADDRESSES.p2pkh, SIGNER_KEY_ADDRESSES.p2wpkh]);

        expect(insertStmt.bind.mock.calls[0][3]).toBe(SIGNER_KEY_ADDRESSES.p2pkh);
      });

      it("a payer is recorded: the key's other addresses are not used either", async () => {
        const { db, insertStmt } = createReplyD1([KEY_AGENT]); // payer unregistered

        const err = await insertReplyToD1(db, OUTBOX_REPLY, [
          SIGNER_KEY_ADDRESSES.p2pkh,
          SIGNER_KEY_ADDRESSES.p2wpkh,
        ]).catch((e: unknown) => e);

        expect(err).toMatchObject({
          name: "ReplyRecipientUnresolvableError",
          candidates: [OUTBOX_REPLY.toBtcAddress],
        });
        expect(insertStmt.run).not.toHaveBeenCalled();
      });

      it("no agent owns the key: the error lists every address tried, then the payer value", async () => {
        const { db } = createReplyD1([SENDER]);
        const tried = [SIGNER_KEY_ADDRESSES.p2pkh, SIGNER_KEY_ADDRESSES.p2wpkh];

        const err = await insertReplyToD1(db, replyNoPayer, tried).catch((e: unknown) => e);

        expect(err).toMatchObject({
          name: "ReplyRecipientUnresolvableError",
          recipient: SIGNER_KEY_ADDRESSES.p2pkh,
          candidates: [...tried, "unknown"],
        });
      });
    });
  });

  describe("ON CONFLICT DO NOTHING reports the stored recipient", () => {
    it("row already stored to P, retry resolves S: result says P (read back), not S", async () => {
      const STORED_P = "bc1qstoredpayer333333333333333333333333333333";
      // This call resolves the payer to STX_SENDER_BTC (S); the existing row holds P.
      const { db, insertStmt, readBackStmt } = createReplyD1([SENDER], STORED_P);

      const result = await insertReplyToD1(db, OUTBOX_REPLY);

      expect(insertStmt.bind.mock.calls[0][3]).toBe(STX_SENDER_BTC);
      expect(result.changes).toBe(0);
      expect(result.toBtcAddress).toBe(STORED_P);
      expect(readBackStmt.bind).toHaveBeenCalledWith(deriveReplyD1Id(OUTBOX_REPLY.messageId));
    });

    it("also reads back the stored text, signature and sent_at (a retry may carry other text)", async () => {
      const { db } = createReplyD1([SENDER], STX_SENDER_BTC, {
        content: "first text",
        bitcoin_signature: "first-signature",
        sent_at: "2026-02-19T22:00:00.000Z",
      });

      const result = await insertReplyToD1(db, OUTBOX_REPLY); // OUTBOX_REPLY.reply differs

      expect(result.stored).toEqual({
        reply: "first text",
        signature: "first-signature",
        repliedAt: "2026-02-19T22:00:00.000Z",
      });
      const sql: string = (db.prepare as ReturnType<typeof vi.fn>).mock.calls
        .map((c: unknown[]) => c[0] as string)
        .find((q: string) => q.includes("FROM inbox_messages"))!;
      expect(sql).toMatch(/content, bitcoin_signature, sent_at/);
    });

    it("a fresh insert (changes 1) reports the resolved recipient without a read-back", async () => {
      const { db, readBackStmt } = createReplyD1([SENDER]);

      const result = await insertReplyToD1(db, OUTBOX_REPLY);

      expect(result).toEqual({ changes: 1, toBtcAddress: STX_SENDER_BTC });
      expect(readBackStmt.first).not.toHaveBeenCalled();
    });
  });

  it("works when toBtcAddress is already a registered BTC address", async () => {
    const { db, insertStmt } = createReplyD1([SENDER]);

    const replyWithBtcRecipient: OutboxReply = {
      ...OUTBOX_REPLY,
      toBtcAddress: STX_SENDER_BTC,
    };

    await insertReplyToD1(db, replyWithBtcRecipient);

    const bindArgs: unknown[] = insertStmt.bind.mock.calls[0];
    // to_btc_address = the BTC address passed through unchanged
    expect(bindArgs[3]).toBe(replyWithBtcRecipient.toBtcAddress);
  });
});

// ── updateMessageStateD1 ──────────────────────────────────────────────────────

describe("updateMessageStateD1", () => {
  const MSG_ID = "msg_1771381602504_30487f5e-1f3a-473a-8068-e040295a76bf";
  const READ_AT = "2026-05-10T12:00:00.000Z";
  const REPLIED_AT = "2026-05-10T12:05:00.000Z";

  it("is a noop when updates object is empty — does not call D1", async () => {
    const db = createMockD1();
    await updateMessageStateD1(db, MSG_ID, {});
    expect(db.prepare).not.toHaveBeenCalled();
  });

  it("builds a single-clause UPDATE when only readAt is provided", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await updateMessageStateD1(db, MSG_ID, { readAt: READ_AT });

    expect(db.prepare).toHaveBeenCalledOnce();
    const sql: string = (db.prepare as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(sql).toContain("UPDATE inbox_messages SET");
    expect(sql).toContain("read_at = ?");
    expect(sql).not.toContain("replied_at");
  });

  it("binds readAt and messageId in correct order for single-field update", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await updateMessageStateD1(db, MSG_ID, { readAt: READ_AT });

    const bindArgs: unknown[] = stmtMock.bind.mock.calls[0];
    expect(bindArgs[0]).toBe(READ_AT);    // first SET value
    expect(bindArgs[1]).toBe(MSG_ID);     // WHERE message_id = ?
  });

  it("builds a single-clause UPDATE when only repliedAt is provided", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await updateMessageStateD1(db, MSG_ID, { repliedAt: REPLIED_AT });

    const sql: string = (db.prepare as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(sql).toContain("replied_at = ?");
    expect(sql).not.toContain("read_at");
  });

  it("binds repliedAt and messageId in correct order for single-field update", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await updateMessageStateD1(db, MSG_ID, { repliedAt: REPLIED_AT });

    const bindArgs: unknown[] = stmtMock.bind.mock.calls[0];
    expect(bindArgs[0]).toBe(REPLIED_AT);
    expect(bindArgs[1]).toBe(MSG_ID);
  });

  it("builds a two-clause UPDATE when both readAt and repliedAt are provided", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await updateMessageStateD1(db, MSG_ID, { readAt: READ_AT, repliedAt: REPLIED_AT });

    const sql: string = (db.prepare as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(sql).toContain("read_at = ?");
    expect(sql).toContain("replied_at = ?");
  });

  it("binds readAt, repliedAt, and messageId in correct order for two-field update", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await updateMessageStateD1(db, MSG_ID, { readAt: READ_AT, repliedAt: REPLIED_AT });

    const bindArgs: unknown[] = stmtMock.bind.mock.calls[0];
    expect(bindArgs[0]).toBe(READ_AT);     // first SET value
    expect(bindArgs[1]).toBe(REPLIED_AT);  // second SET value
    expect(bindArgs[2]).toBe(MSG_ID);      // WHERE message_id = ?
  });

  it("calls .run() on the prepared statement", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    await updateMessageStateD1(db, MSG_ID, { readAt: READ_AT });

    expect(stmtMock.run).toHaveBeenCalledOnce();
  });

  it("targets the correct row via WHERE message_id = ?", async () => {
    const db = createMockD1();
    const stmtMock = createPreparedStatement();
    (db.prepare as ReturnType<typeof vi.fn>).mockReturnValue(stmtMock);

    const customMsgId = "msg_custom_id_for_test";
    await updateMessageStateD1(db, customMsgId, { readAt: READ_AT });

    const bindArgs: unknown[] = stmtMock.bind.mock.calls[0];
    // Last bind param must be the messageId (WHERE clause)
    expect(bindArgs[bindArgs.length - 1]).toBe(customMsgId);
  });
});
