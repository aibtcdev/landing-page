/**
 * D1 dual-write helpers for inbox_messages table.
 *
 * Phase 2.5 Step 1 — reversible scaffolding.
 * These helpers INSERT alongside existing KV writes; they do NOT replace them.
 * Reads still come from KV. The cutover (read flip + write removal) is Steps 3+4.
 *
 * Failure contract: callers wrap these in ctx.waitUntil(...).catch(logger.error)
 * so a D1 INSERT failure is logged-and-swallowed and never blocks the response.
 *
 * Field mapping verified against real KV records sampled 2026-05-09:
 *   inbox:message:msg_1771381602504_30487f5e-1f3a-473a-8068-e040295a76bf
 *   inbox:reply:msg_1771381860132_537377a5-2550-4753-a11f-841e9ddecd90
 *
 * InboxMessage fields: messageId, fromAddress (STX payer), toBtcAddress, toStxAddress,
 *   content, paymentTxid?, paymentSatoshis, sentAt, authenticated, recoveredViaTxid?,
 *   senderBtcAddress?, senderSignature?, replyTo?, paymentStatus?, paymentId?, receiptId?
 *
 * OutboxReply fields: messageId (parent), fromAddress (replier BTC), toBtcAddress
 *   (sender STX — may need resolution to BTC via the D1 agents table), reply, signature, repliedAt
 *
 * Note on OutboxReply.toBtcAddress: the field name is "toBtcAddress" but the value
 * can be a Stacks address (SP...). Always call resolveReplyRecipientBtcAddress before
 * persisting. See Phase 1.4 post-mortem (#680/#681/#682).
 *
 * See: https://github.com/aibtcdev/landing-page/issues/697
 */

import type { InboxMessage, OutboxReply } from "./types";
import { deriveReplyD1Id } from "./d1-pk";

/**
 * Detect the SQLite UNIQUE-constraint violation on the inbox_messages
 * payment_txid partial index (idx_inbox_payment_txid).
 *
 * @cloudflare/workers-types does not surface SQLite constraint codes — only
 * the wrapped message string. We substring-match the fully-qualified
 * `<table>.<column>` identifier inside the SQLite error message, which
 * narrows to the exact constraint without requiring the surrounding
 * wrapper text to stay byte-identical across runtime versions.
 *
 * False-positive risk: another error whose message coincidentally contains
 * the literal `UNIQUE constraint failed: inbox_messages.payment_txid` would
 * match. In practice SQLite only emits that phrasing for this specific
 * constraint, so the risk is bounded by SQLite's own behavior — schema
 * changes can't introduce a collision unless they reuse the
 * `inbox_messages.payment_txid` column name. The Copilot review on #756
 * raised the concern; the substring approach is the deliberate trade-off.
 *
 * Re-check periodically against `@cloudflare/workers-types` releases — when
 * D1 introduces structured error codes, switch to those.
 */
export function isPaymentTxidUniqueViolation(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes("UNIQUE constraint failed: inbox_messages.payment_txid");
}

/**
 * Resolve the reply recipient's BTC address from the D1 `agents` table.
 *
 * OutboxReply.toBtcAddress can be a Stacks address (pre-resolution) because the
 * outbox route stores message.fromAddress (which is a STX address for inbound messages)
 * directly into the toBtcAddress field. The candidate is matched against both
 * `agents.btc_address` and `agents.stx_address`, and the row's `btc_address` is returned.
 *
 * The lookup reads D1 rather than KV on purpose: `inbox_messages.to_btc_address` is a
 * foreign key to `agents(btc_address)`, so D1 is the only source that says whether the
 * INSERT can succeed. Reading KV here let three cases through to a FOREIGN KEY failure
 * (answered as a retryable 503) that no retry could fix (#1167): a recipient that is not
 * an STX address and not a registered agent (e.g. a `bc1...` or testnet `ST...` value),
 * and a KV `stx:` record whose D1 row is gone. It also answered a non-retryable 422 to a
 * sender who had just registered but whose KV record had not reached this colo yet.
 *
 * Returns null if there is no registered agent to resolve (an unknown sender, or an
 * address with no `agents` row). insertReplyToD1 then throws ReplyRecipientUnresolvableError.
 */
export async function resolveReplyRecipientBtcAddress(
  db: D1Database,
  candidateAddress: string
): Promise<string | null> {
  // The inbox route stores "unknown" when a message has no payer STX address
  // (e.g. txid recovery). There is no agent to reply to.
  if (!candidateAddress || candidateAddress === "unknown") return null;

  const row = await db
    .prepare(
      `SELECT btc_address FROM agents WHERE btc_address = ?1 OR stx_address = ?1 LIMIT 1`
    )
    .bind(candidateAddress)
    .first<{ btc_address: string }>();
  return typeof row?.btc_address === "string" ? row.btc_address : null;
}

/**
 * INSERT an inbound inbox message (is_reply=0) into D1.
 *
 * Column mapping (verified against migrations/003_inbox_messages.sql):
 *   message_id          <- message.messageId
 *   is_reply            <- 0 (inbound)
 *   reply_to_message_id <- message.replyTo ?? NULL (threading, not FK-enforced at dual-write time)
 *   from_stx_address    <- message.fromAddress (x402 payer's STX address)
 *   from_btc_address    <- NULL (inbound: sender identified by STX, not BTC)
 *   to_btc_address      <- message.toBtcAddress
 *   to_stx_address      <- message.toStxAddress
 *   content             <- message.content
 *   payment_txid        <- message.paymentTxid ?? NULL
 *   payment_satoshis    <- message.paymentSatoshis ?? NULL
 *   payment_status      <- message.paymentStatus ?? NULL
 *   payment_terminal_reason <- NULL (set later by reconciliation worker)
 *   payment_error_code  <- NULL (set later by reconciliation worker)
 *   payment_replacement_txid <- NULL
 *   payment_id          <- message.paymentId ?? NULL
 *   receipt_id          <- message.receiptId ?? NULL
 *   recovered_via_txid  <- message.recoveredViaTxid ? 1 : 0
 *   authenticated       <- message.authenticated ? 1 : 0
 *   bitcoin_signature   <- message.senderSignature ?? NULL
 *   sender_btc_address  <- message.senderBtcAddress ?? NULL
 *   sent_at             <- message.sentAt
 *   read_at             <- NULL (message just delivered)
 *   replied_at          <- NULL (no reply yet)
 */
/**
 * Result shape for D1 writes that need to report actual row-change count
 * to callers performing idempotent stats maintenance.
 */
export interface D1WriteResult {
  /** Number of rows actually written (0 = no-op / duplicate, 1 = inserted). */
  changes: number;
}

/** insertReplyToD1 result: the row-change count plus the stored recipient. */
export interface ReplyWriteResult extends D1WriteResult {
  /**
   * The reply row's to_btc_address as stored. When changes is 0 the row already
   * existed (ON CONFLICT DO NOTHING) and this is read back from it, so it is the
   * value from the first write even if this call resolved a different recipient.
   */
  toBtcAddress: string;
  /**
   * Only when changes is 0: the existing row's reply text, signature and timestamp,
   * read back with its recipient. A retry may carry different text than the first
   * write, so the caller derives repliedAt and the feedbackHash from these, not from
   * its own request. Absent if the row could not be read back.
   */
  stored?: { reply: string; signature: string; repliedAt: string };
}

export async function insertInboundMessageToD1(
  db: D1Database,
  message: InboxMessage
): Promise<D1WriteResult> {
  const result = await db
    .prepare(
      `INSERT INTO inbox_messages (
        message_id, is_reply, reply_to_message_id,
        from_stx_address, from_btc_address,
        to_btc_address, to_stx_address,
        content, payment_txid, payment_satoshis,
        payment_status, payment_terminal_reason,
        payment_error_code, payment_replacement_txid,
        payment_id, receipt_id,
        recovered_via_txid, authenticated,
        bitcoin_signature, sender_btc_address,
        sent_at, read_at, replied_at
      ) VALUES (
        ?, 0, ?,
        ?, NULL,
        ?, ?,
        ?, ?, ?,
        ?, NULL, NULL, NULL,
        ?, ?,
        ?, ?,
        ?, ?,
        ?, NULL, NULL
      ) ON CONFLICT(message_id) DO NOTHING`
    )
    .bind(
      message.messageId,
      message.replyTo ?? null,
      // from_stx_address = fromAddress (x402 payer's STX address)
      message.fromAddress,
      message.toBtcAddress,
      message.toStxAddress ?? null,
      message.content,
      message.paymentTxid ?? null,
      message.paymentSatoshis ?? null,
      message.paymentStatus ?? null,
      message.paymentId ?? null,
      message.receiptId ?? null,
      // recovered_via_txid: 0 = false, 1 = true
      message.recoveredViaTxid ? 1 : 0,
      message.authenticated ? 1 : 0,
      message.senderSignature ?? null,
      message.senderBtcAddress ?? null,
      message.sentAt
    )
    .run();
  return { changes: result.meta.changes };
}

/**
 * UPDATE read_at and/or replied_at on an existing D1 inbox_messages row.
 *
 * Called from the mark-read PATCH and the outbox-reply POST to keep D1 in
 * sync with KV state updates. Builds a dynamic SET clause so callers only
 * pass the fields they actually changed.
 *
 * Safety contract:
 *  - Noop when updates is empty (no fields → no SQL executed).
 *  - Caller is expressing "set this to this value now"; we do NOT coalesce
 *    here — the caller already checked KV state before deciding what to send.
 *  - If the D1 row doesn't exist (orphan-recipient messages), the UPDATE
 *    simply affects 0 rows; no error is raised.
 *  - Callers wrap this in ctx.waitUntil(...).catch(logger.error) so a D1
 *    failure is logged-and-swallowed and never blocks the response.
 */
export async function updateMessageStateD1(
  db: D1Database,
  messageId: string,
  updates: { readAt?: string; repliedAt?: string }
): Promise<void> {
  const setClauses: string[] = [];
  const values: unknown[] = [];
  if (updates.readAt !== undefined) {
    setClauses.push("read_at = ?");
    values.push(updates.readAt);
  }
  if (updates.repliedAt !== undefined) {
    setClauses.push("replied_at = ?");
    values.push(updates.repliedAt);
  }
  if (setClauses.length === 0) return; // noop guard — nothing to update
  values.push(messageId);
  await db
    .prepare(
      `UPDATE inbox_messages SET ${setClauses.join(", ")} WHERE message_id = ?`
    )
    .bind(...(values as Parameters<D1PreparedStatement["bind"]>))
    .run();
}

/**
 * Thrown by insertReplyToD1 when the reply recipient (the original sender) has no
 * row in the D1 agents table. inbox_messages.to_btc_address is NOT NULL with a foreign key
 * to agents(btc_address), so a reply to an unregistered sender cannot be stored until
 * that sender registers: retrying sooner cannot help, and it is not a D1 outage. Callers match on `name` (not
 * instanceof) so the check survives module mocking in tests.
 */
export class ReplyRecipientUnresolvableError extends Error {
  /** The candidate that decided routing: the signed sender when the payer is unknown, else the payer. */
  readonly recipient: string;
  /**
   * The recipient candidates considered, in order: the signed sender and the other
   * addresses of its key (only when no payer was recorded), then the payer value. Lets
   * logs show the real candidates, not just "unknown".
   */
  readonly candidates: string[];
  constructor(candidates: string[], messageId: string) {
    super(
      `Unable to resolve reply recipient BTC address from ${candidates
        .map((c) => `"${c}"`)
        .join(" or ")} for messageId "${messageId}"`
    );
    this.name = "ReplyRecipientUnresolvableError";
    this.candidates = candidates;
    this.recipient = candidates[0] ?? "";
  }
}

/**
 * INSERT a reply (is_reply=1) into D1.
 *
 * Column mapping (verified against migrations/003_inbox_messages.sql):
 *   message_id          <- deriveReplyD1Id(reply.messageId) (synthesized PK, avoids collision with inbound)
 *   is_reply            <- 1 (reply)
 *   reply_to_message_id <- reply.messageId (FK to parent inbound row)
 *   from_stx_address    <- NULL (reply: sender identified by BTC, not STX)
 *   from_btc_address    <- reply.fromAddress (replier's BTC address)
 *   to_btc_address      <- resolvedToBtcAddress (reply.toBtcAddress, the payer, BTC or STX,
 *                          looked up in D1 agents; the parent's signed senderBtcAddress,
 *                          or another address of its BIP-137 key, only when no payer
 *                          was recorded, "unknown")
 *   to_stx_address      <- NULL (replies route by BTC)
 *   content             <- reply.reply
 *   payment_txid        <- NULL (replies are free)
 *   payment_satoshis    <- NULL (replies are free)
 *   payment_status      <- NULL (no payment)
 *   payment_terminal_reason <- NULL
 *   payment_error_code  <- NULL
 *   payment_replacement_txid <- NULL
 *   payment_id          <- NULL
 *   receipt_id          <- NULL
 *   recovered_via_txid  <- 0
 *   authenticated       <- 0 (BIP-322 signature stored in bitcoin_signature)
 *   bitcoin_signature   <- reply.signature
 *   sender_btc_address  <- NULL (for replies, from_btc_address is the signer)
 *   sent_at             <- reply.repliedAt
 *   read_at             <- NULL
 *   replied_at          <- NULL
 */
export async function insertReplyToD1(
  db: D1Database,
  reply: OutboxReply,
  signerAddresses: string[] = []
): Promise<ReplyWriteResult> {
  // The reply goes to the payer's agent. The parent's signed sender is used only when
  // no payer was recorded (fromAddress "unknown", e.g. txid recovery, #1166). The sender
  // signature covers only "Inbox Message | {content}" (no recipient, payer or time), so
  // it can be replayed onto a message someone else paid for: letting it override a known
  // payer would hand the reply to whoever's signature was attached. A signer who is the
  // payer's agent resolves to the same agents row as the payer, so routing by the payer
  // already replies to them.
  //
  // signerAddresses is signerAddressCandidates(parent): the stored senderBtcAddress, then
  // the other addresses of the same BIP-137 key, so an agent registered by bc1q is found
  // even when its wallet signed with a P2PKH or P2SH-P2WPKH header. The first that
  // resolves to a registered agent wins.
  const payerUnknown = !reply.toBtcAddress || reply.toBtcAddress === "unknown";
  const useSigner = payerUnknown && signerAddresses.length > 0;
  const candidates = useSigner ? [...signerAddresses, reply.toBtcAddress] : [reply.toBtcAddress];
  let resolvedToBtcAddress: string | null = null;
  for (const candidate of useSigner ? signerAddresses : candidates) {
    resolvedToBtcAddress = await resolveReplyRecipientBtcAddress(db, candidate);
    if (resolvedToBtcAddress) break;
  }
  if (!resolvedToBtcAddress) {
    throw new ReplyRecipientUnresolvableError(candidates, reply.messageId);
  }

  const replyMessageId = deriveReplyD1Id(reply.messageId);

  const result = await db
    .prepare(
      `INSERT INTO inbox_messages (
        message_id, is_reply, reply_to_message_id,
        from_stx_address, from_btc_address,
        to_btc_address, to_stx_address,
        content, payment_txid, payment_satoshis,
        payment_status, payment_terminal_reason,
        payment_error_code, payment_replacement_txid,
        payment_id, receipt_id,
        recovered_via_txid, authenticated,
        bitcoin_signature, sender_btc_address,
        sent_at, read_at, replied_at
      ) VALUES (
        ?, 1, ?,
        NULL, ?,
        ?, NULL,
        ?, NULL, NULL,
        NULL, NULL, NULL, NULL,
        NULL, NULL,
        0, 0,
        ?, NULL,
        ?, NULL, NULL
      ) ON CONFLICT(message_id) DO NOTHING`
    )
    .bind(
      replyMessageId,
      // reply_to_message_id = parent inbound message ID
      reply.messageId,
      // from_btc_address = replier's BTC address
      reply.fromAddress,
      resolvedToBtcAddress,
      // content = reply text
      reply.reply,
      // bitcoin_signature = BIP-322 signature
      reply.signature,
      reply.repliedAt
    )
    .run();
  if (result.meta.changes === 0) {
    // ON CONFLICT DO NOTHING: the reply row already existed (a partial-write recovery
    // or a concurrent retry) and keeps its first to_btc_address, text, signature and
    // sent_at, which may differ from this call's. Report the stored values.
    const stored = await db
      .prepare(
        `SELECT to_btc_address, content, bitcoin_signature, sent_at
         FROM inbox_messages WHERE message_id = ? AND is_reply = 1`
      )
      .bind(replyMessageId)
      .first<{
        to_btc_address: string;
        content: string | null;
        bitcoin_signature: string | null;
        sent_at: string | null;
      }>();
    return {
      changes: 0,
      toBtcAddress:
        typeof stored?.to_btc_address === "string" ? stored.to_btc_address : resolvedToBtcAddress,
      ...(typeof stored?.content === "string" &&
        typeof stored.sent_at === "string" && {
          stored: {
            reply: stored.content,
            signature: stored.bitcoin_signature ?? "",
            repliedAt: stored.sent_at,
          },
        }),
    };
  }
  return { changes: result.meta.changes, toBtcAddress: resolvedToBtcAddress };
}

/**
 * Mark a single inbox message as read using a WHERE read_at IS NULL guard
 * to prevent double-decrement of the unread counter.
 *
 * Returns {changes: 1} when a real unread→read transition happened.
 * Returns {changes: 0} when the message was already read or doesn't exist.
 *
 * Callers MUST check changes === 1 before calling decrementUnreadStats().
 *
 * The btcAddress gate prevents a caller from marking another agent's
 * messages as read (address-match security, same pattern as getInboxMessageFromD1).
 */
export async function markMessageReadIfUnread(
  db: D1Database,
  messageId: string,
  btcAddress: string,
  readAt: string
): Promise<D1WriteResult> {
  const result = await db
    .prepare(
      `UPDATE inbox_messages
       SET read_at = ?
       WHERE message_id = ?
         AND to_btc_address = ?
         AND is_reply = 0
         AND read_at IS NULL`
    )
    .bind(readAt, messageId, btcAddress)
    .run();
  return { changes: result.meta.changes };
}
