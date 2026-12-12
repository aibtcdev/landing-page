/**
 * POST /api/bounties/[id]/paid
 *
 * Poster proves payment with an on-chain sBTC txid. The poster pays every
 * member of the winning submission directly (a solo entry has one member),
 * and each member's transfer is verified on its own. Verification chain:
 *   - tx exists on Hiro, anchored, status=success
 *   - sBTC `transfer` contract call
 *   - sender = poster, recipient = an unpaid member, amount >= that member's share
 *   - memo = BNTY:{bountyId}  (the anti-fraud binding)
 *   - block_time in [acceptedAt - 60s, acceptedAt + PAY_GRACE_MS)
 *
 * Allowed when the bounty's derived status is `winner-announced`, or when it
 * is `abandoned` after acceptance and the verified payment tx itself landed
 * inside the pay-grace window (#1110). The canonical txid that Hiro returns is
 * what we store (not the raw input).
 *
 * One txid can pay several members (a contract call with one transfer each).
 * The bounty flips to `paid` only once no member is left unpaid; until then
 * the response's `payout.unpaid` lists who is still owed and how much.
 *
 * A txid whose events could not all be read is stored as unread for the
 * winning entry, so the detail view stops listing the unpaid members in
 * `payments` (#1165); a later read of the same txid to the end clears it.
 * A txid that can never be read to the end (EVENTS_TRUNCATED, even with no
 * member found yet) is stored as final. If the marker cannot be stored, the
 * answer is a retryable 503 that still says not to pay the unpaid members,
 * never a bare 500 a client could read as "not paid".
 */

import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { verifyBitcoinSignature } from "@/lib/bitcoin-verify";
import { DEFAULT_RETRY_AFTER_SECONDS } from "@/lib/stacks-api-fetch";
import { TX_EVENT_MAX } from "@/lib/stacks-tx-events";
import { stripHexPrefix } from "@/lib/validation/signature";
import { createLogger, createConsoleLogger, isLogsRPC } from "@/lib/logging";
import {
  PAY_GRACE_MS,
  SIGNATURE_WINDOW_SECONDS,
  bountyStatus,
  buildPaidMessage,
  buildPayout,
  clearPayoutUnread,
  getBounty,
  isWithinSignatureWindow,
  isPaidTransferConflict,
  listMembers,
  listUnreadPayouts,
  markPayoutUnread,
  recordMemberPayments,
  validatePaid,
  verifyPayoutTxid,
  type BountyPayout,
  type BountyTeamMember,
  type UnreadPayout,
} from "@/lib/bounty";

/** Retry-After for a payout whose unread marker could not be stored (D1 error). */
const UNREAD_STORE_RETRY_AFTER_SECONDS = 5;

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const rayId = request.headers.get("cf-ray") || crypto.randomUUID();
  const { id } = await params;
  if (!id) return NextResponse.json({ error: "missing_id" }, { status: 400 });

  try {
    const { env, ctx } = await getCloudflareContext();
    const logger = isLogsRPC(env.LOGS)
      ? createLogger(env.LOGS, ctx, { route: "/api/bounties/[id]/paid", method: "POST", rayId, bountyId: id })
      : createConsoleLogger({ route: "/api/bounties/[id]/paid", method: "POST", rayId, bountyId: id });

    const db = env.DB as D1Database | undefined;
    const kv = env.VERIFIED_AGENTS as KVNamespace;
    if (!db) {
      return NextResponse.json(
        { error: "transient_d1_unavailable", retry_after: 5 },
        { status: 503, headers: { "Retry-After": "5" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = validatePaid(body);
    if ("errors" in parsed && parsed.errors) {
      return NextResponse.json({ error: "validation", details: parsed.errors }, { status: 400 });
    }
    const data = parsed.data!;

    if (!isWithinSignatureWindow(data.signedAt, SIGNATURE_WINDOW_SECONDS)) {
      return NextResponse.json({ error: "stale_signature" }, { status: 400 });
    }

    const bounty = await getBounty(db, id);
    if (!bounty) return NextResponse.json({ error: "not_found" }, { status: 404 });

    // Verify signature against poster
    const message = buildPaidMessage({
      bountyId: bounty.id,
      txid: data.txid,
      signedAt: data.signedAt,
    });
    let sigResult;
    try {
      sigResult = verifyBitcoinSignature(data.signature, message, bounty.posterBtcAddress);
    } catch (e) {
      return NextResponse.json(
        { error: "invalid_signature", message: (e as Error).message },
        { status: 400 }
      );
    }
    if (!sigResult.valid || sigResult.address !== bounty.posterBtcAddress) {
      return NextResponse.json(
        {
          error: "signature_verification_failed",
          message: "Paid must be signed by the bounty poster.",
        },
        { status: 403 }
      );
    }

    // Status guard — must be winner-announced, or abandoned-after-accept
    // (a poster who paid on-chain inside PAY_GRACE_MS may submit proof late).
    const status = bountyStatus(bounty);
    const isAbandonedAfterAccept =
      status === "abandoned" && Boolean(bounty.acceptedAt);
    // The reply for a txid already recorded on this entry (a retry after a
    // lost response): 200 with what is recorded, so a client never takes it
    // as a failure and pays again. Txids compare without 0x and case.
    const sameTxid = (a: string, b: string) =>
      stripHexPrefix(a).toLowerCase() === stripHexPrefix(b).toLowerCase();
    // `unread`: this txid's events could not all be read, so a member not yet
    // recorded may still be paid by it (#1157). Never call them "owed" then:
    // the poster would pay them twice. A retryable read says to retry the
    // same txid; a final one (truncated / incomplete) reads the same on a
    // retry, so it says to report the txid instead.
    type Unread = { final: true } | { final: false; retryAfterSeconds: number };
    const unreadFields = (unread: Unread) =>
      unread.final
        ? { eventsIncomplete: true }
        : { eventsIncomplete: true, retryAfterSeconds: unread.retryAfterSeconds };
    const unreadHeaders = (unread: Unread | undefined, unpaidCount: number) =>
      unread && !unread.final && unpaidCount > 0
        ? { headers: { "Retry-After": String(unread.retryAfterSeconds) } }
        : undefined;
    const unreadAdvice = (unread: Unread) =>
      unread.final
        ? "Its events cannot all be read, so it cannot be checked automatically. Do not pay them again: report the txid at https://github.com/aibtcdev/landing-page/issues so it can be checked by hand."
        : `Retry POST /paid with this same txid in ${unread.retryAfterSeconds}s before sending them anything.`;
    // Markers other payout txids of this entry left. While one is set, the
    // detail view holds back `payments` (#1165), so a reply here must not say
    // "still owed, send each" either: that tx may already pay those members.
    // null: the markers could not be read, so that is unknown (fail closed).
    const otherUnread = async (txid: string): Promise<UnreadPayout[] | null> => {
      if (!bounty.acceptedSubmissionId) return [];
      try {
        const all = await listUnreadPayouts(db, bounty.acceptedSubmissionId);
        return all.filter((u) => !sameTxid(u.txid, txid));
      } catch (e) {
        logger.warn("bounty.paid_unread_list_failed", { bountyId: bounty.id, error: String(e) });
        return null;
      }
    };
    const heldBack = (others: UnreadPayout[] | null, payout: BountyPayout) => {
      if (others !== null && others.length === 0) return null;
      const who = payout.unpaid.map((u) => u.stxAddress).join(", ");
      return others === null
        ? {
            fields: { paymentsUnavailable: true as const },
            advice: `It is unknown whether another payout tx already pays ${who}, because the records of partly read payouts could not be loaded. Do not pay them yet: check GET /api/bounties/${bounty.id} first.`,
          }
        : {
            fields: { unreadPayouts: others },
            advice: `Payout tx ${others.map((u) => u.txid).join(", ")} could not be read to the end and may already pay ${who}. Do not pay them again: see unreadPayouts in GET /api/bounties/${bounty.id}.`,
          };
    };
    const recordedReply = async (team: BountyTeamMember[], unread?: Unread) => {
      const mine = team.filter((m) => m.paidTxid && sameTxid(m.paidTxid, data.txid));
      if (mine.length === 0) return null;
      const payout = buildPayout(team);
      const held = !unread && payout.unpaid.length > 0 ? heldBack(await otherUnread(data.txid), payout) : null;
      return NextResponse.json({
        bounty: { ...bounty, status },
        alreadyRecorded: true,
        paidMembers: mine.map((m) => ({
          btcAddress: m.btcAddress,
          stxAddress: m.stxAddress,
          amountSats: m.paidAmountSats ?? m.shareSats,
        })),
        payout,
        ...(unread && payout.unpaid.length > 0 && unreadFields(unread)),
        ...held?.fields,
        message:
          payout.unpaid.length === 0
            ? "This txid is already recorded. Every member is paid."
            : unread
              ? `This txid is already recorded for ${payout.membersPaid} of ${payout.membersTotal} members. It has not been checked for ${payout.unpaid
                  .map((u) => u.stxAddress)
                  .join(", ")}. ${unreadAdvice(unread)}`
              : held
                ? `This txid is already recorded. ${payout.membersPaid} of ${payout.membersTotal} members paid. ${held.advice}`
                : `This txid is already recorded. ${payout.membersPaid} of ${payout.membersTotal} members paid; still owed: ${payout.unpaid
                  .map((u) => `${u.amountSats} sats to ${u.stxAddress}`)
                  .join(", ")}.`,
      }, unreadHeaders(unread, payout.unpaid.length));
    };

    if (status === "paid") {
      const done = bounty.acceptedSubmissionId
        ? await recordedReply((await listMembers(db, [bounty.acceptedSubmissionId])).get(bounty.acceptedSubmissionId) ?? [])
        : null;
      if (done) return done;
      return NextResponse.json(
        {
          error: "already_paid",
          message: "This bounty is already paid: every member's payment is verified.",
          status,
        },
        { status: 409 }
      );
    }
    if (status !== "winner-announced" && !isAbandonedAfterAccept) {
      return NextResponse.json(
        {
          error: "invalid_state",
          message: `Cannot mark paid in status "${status}". Accept a submission first.`,
          status,
        },
        { status: 422 }
      );
    }

    if (!bounty.acceptedSubmissionId) {
      return NextResponse.json(
        { error: "invalid_state", message: "Bounty has no accepted submission." },
        { status: 422 }
      );
    }

    const submissionId = bounty.acceptedSubmissionId;
    // Best effort: a marker left behind only keeps the detail view from
    // listing the unpaid members, the safe side of a missed clear.
    const clearUnread = async (txid: string) => {
      try {
        await clearPayoutUnread(db, { submissionId, txid });
      } catch (e) {
        logger.warn("bounty.paid_unread_clear_failed", { bountyId: bounty.id, txid, error: String(e) });
      }
    };
    const team = (await listMembers(db, [submissionId])).get(submissionId) ?? [];
    // Store (or turn final) the marker, before anything is recorded. Returns
    // null once stored. On a D1 error (or 033 not applied yet) nothing is
    // recorded: answer a retryable 503 that still names the unpaid members and
    // says not to pay them, never a bare 500 a client could read as "not paid".
    const storeUnread = async (txid: string, final: boolean) => {
      try {
        await markPayoutUnread(db, { submissionId, txid, final, markedAt: new Date().toISOString() });
        return null;
      } catch (e) {
        logger.error("bounty.paid_unread_store_failed", { bountyId: bounty.id, txid, final, error: String(e) });
        const payout = buildPayout(team);
        return NextResponse.json(
          {
            error: "transient_store_failed",
            code: "STORE_FAILED",
            payout,
            eventsIncomplete: true,
            retryAfterSeconds: UNREAD_STORE_RETRY_AFTER_SECONDS,
            message: `Hiro could not return all of this transaction's events, so it may pay ${payout.unpaid
              .map((u) => u.stxAddress)
              .join(", ")}. Do not pay them again. This check could not be saved, so nothing was recorded: retry POST /paid with this same txid in ${UNREAD_STORE_RETRY_AFTER_SECONDS}s.`,
          },
          { status: 503, headers: { "Retry-After": String(UNREAD_STORE_RETRY_AFTER_SECONDS) } }
        );
      }
    };
    if (team.length === 0) {
      return NextResponse.json(
        { error: "submission_not_found", message: "Accepted submission has no members on record." },
        { status: 500 }
      );
    }
    const unpaid = team.filter((m) => !m.paidTxid);
    if (unpaid.length === 0) {
      const done = await recordedReply(team);
      if (done) return done;
      return NextResponse.json(
        {
          error: "already_paid",
          message: "Every member of the winning submission is already paid.",
          payout: buildPayout(team),
        },
        { status: 409 }
      );
    }

    // On-chain verification via Hiro. One txid may pay members of several
    // bounties: each transfer carries its own BNTY memo, and each transfer is
    // recorded once (unique on txid + event index), so no txid-wide lock.
    const verify = await verifyPayoutTxid({
      txid: data.txid,
      bounty,
      recipients: unpaid.map((m) => ({
        btcAddress: m.btcAddress,
        stxAddress: m.stxAddress,
        amountSats: m.shareSats,
      })),
      logger,
      hiroApiKey: env.HIRO_API_KEY,
      kv,
    });
    if (!verify.ok) {
      // Retrying a txid already recorded for some members: re-verifying lets
      // any other member it pays be recorded. When it adds nobody, or Hiro
      // cannot be read right now, the answer is "already recorded", never an
      // error a client could take as "not paid".
      const unread: Unread | undefined =
        verify.code === "EVENTS_TRUNCATED"
          ? { final: true }
          : verify.code === "RATE_LIMITED" || verify.code === "HIRO_UNREACHABLE"
            ? { final: false, retryAfterSeconds: verify.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS }
            : undefined;
      // Any other answer comes from reading the tx (all of it, or what decides
      // it): no unpaid member is paid by it, so the detail can list them again.
      if (!unread && verify.code !== "TX_NOT_FOUND" && verify.code !== "TX_NOT_CONFIRMED") {
        await clearUnread(data.txid);
      }
      // A tx that can never be read to the end may pay any unpaid member,
      // whether or not an earlier read found one: store it as final, so a
      // marker a retryable read left turns final and a tx cut off before any
      // member transfer is marked too. Only when the tx is tied to this
      // bounty, though: a final marker is cleared only by hand, so one
      // unrelated txid (the poster's own large contract call, pasted by
      // mistake) must not hide the payment hints. Tied: the loaded events
      // show a transfer to an unpaid member or this bounty's memo, or the txid
      // is already recorded for a member.
      const linked =
        verify.linked === true || team.some((m) => m.paidTxid && sameTxid(m.paidTxid, data.txid));
      let unlinkedTruncated = false;
      if (verify.code === "EVENTS_TRUNCATED") {
        if (linked) {
          const failed = await storeUnread(data.txid, true);
          if (failed) return failed;
        } else {
          await clearUnread(data.txid);
          unlinkedTruncated = true;
        }
      } else if (verify.eventsUnread) {
        // A later page could not be read before any member was found in it:
        // the unread page may hold the payout, so hold the hints back until a
        // retry reads it all (non-final, cleared by that read). A final
        // marker stays final (markPayoutUnread never lowers it).
        const failed = await storeUnread(data.txid, false);
        if (failed) return failed;
      }
      const retryReply = await recordedReply(team, unread);
      if (retryReply) return retryReply;
      const statusCode = verify.code === "TX_NOT_CONFIRMED" ? 422 : 400;
      logger.warn("bounty.paid_verification_failed", {
        bountyId: bounty.id,
        code: verify.code,
        txid: data.txid,
      });
      if (verify.code === "RATE_LIMITED" || verify.code === "HIRO_UNREACHABLE") {
        // Retryable: Hiro could not be read, the txid has not been judged.
        const retryAfter = verify.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS;
        return NextResponse.json(
          {
            error: verify.code.toLowerCase(),
            message: verify.eventsUnread
              ? `${verify.message} Some of its events are not read yet and may pay ${unpaid
                  .map((m) => m.stxAddress)
                  .join(", ")}. Do not pay them: retry POST /paid with this same txid in ${retryAfter}s.`
              : verify.message,
            code: verify.code,
            retryAfterSeconds: retryAfter,
            ...(verify.eventsUnread && { eventsIncomplete: true }),
          },
          {
            status: verify.code === "RATE_LIMITED" ? 429 : 503,
            headers: { "Retry-After": String(retryAfter) },
          }
        );
      }
      return NextResponse.json(
        {
          error: verify.code.toLowerCase(),
          message: unlinkedTruncated
            ? `The transaction has more events than can be read, and none of the first ${TX_EVENT_MAX} is an sBTC transfer from the poster to an unpaid member or carries the memo BNTY:${bounty.id}, so it is not taken as this bounty's payout. Check the txid. If it is the payout, do not pay again: report it at https://github.com/aibtcdev/landing-page/issues so it can be checked by hand.`
            : verify.message,
          code: verify.code,
        },
        { status: statusCode }
      );
    }

    const unread: Unread | undefined =
      verify.eventsIncomplete === "final"
        ? { final: true }
        : verify.eventsIncomplete === "retryable"
          ? { final: false, retryAfterSeconds: verify.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS }
          : undefined;

    // Persist — use Hiro's canonical tx_id as the stored value.
    const paidAt = verify.blockTimeIso ?? new Date().toISOString();
    const acceptedMs = bounty.acceptedAt ? Date.parse(bounty.acceptedAt) : NaN;
    const paidMs = Date.parse(paidAt);
    if (
      !Number.isNaN(acceptedMs) &&
      !Number.isNaN(paidMs) &&
      paidMs >= acceptedMs + PAY_GRACE_MS
    ) {
      logger.warn("bounty.paid_after_grace", {
        bountyId: bounty.id,
        acceptedAt: bounty.acceptedAt,
        paidAt,
        txid: data.txid,
      });
      return NextResponse.json(
        {
          error: "invalid_state",
          message: `Cannot mark paid in status "${status}". Payment landed after the pay-grace window closed.`,
          status,
        },
        { status: 422 }
      );
    }

    // Before recording: the moment the lead is recorded, the detail view
    // would otherwise list the unread members as owed (#1165). If this write
    // fails nothing is recorded, and the poster retries the same txid.
    if (unread && verify.matched.length < unpaid.length) {
      const failed = await storeUnread(verify.canonicalTxid, unread.final);
      if (failed) return failed;
    }

    let recorded: { recordedMembers: string[]; bountyPaid: boolean };
    try {
      recorded = await recordMemberPayments(db, {
        bountyId: bounty.id,
        submissionId,
        txid: verify.canonicalTxid,
        paidAt,
        // Hiro always gives an event_index in practice; -1 keeps a missing one
        // inside the (paid_txid, paid_event_index) unique index, which treats
        // NULLs as distinct. A routed payout needs the index to bind its memo,
        // so only a direct transfer (one event) can ever reach this with -1.
        payments: verify.matched.map((m) => ({
          btcAddress: m.btcAddress,
          eventIndex: m.eventIndex ?? -1,
          amountSats: m.amount,
        })),
      });
    } catch (e) {
      // Only the one-record-per-transfer index means "already recorded";
      // anything else is a server error, not a duplicate.
      if (!isPaidTransferConflict(e)) throw e;
      logger.warn("bounty.paid_unique_violation", {
        bountyId: bounty.id,
        canonicalTxid: verify.canonicalTxid,
        error: String(e),
      });
      // The read got to the end: any unpaid member it does not pay is not
      // paid by it, so its marker goes as on the success path below.
      if (!unread) await clearUnread(verify.canonicalTxid);
      return NextResponse.json(
        {
          error: "txid_already_redeemed",
          message: "This transfer is already recorded as a payout.",
        },
        { status: 409 }
      );
    }
    // After recording, so the unpaid members are never listed as owed while
    // the ones this read found are not recorded yet.
    if (!unread) await clearUnread(verify.canonicalTxid);
    if (recorded.recordedMembers.length === 0) {
      // A concurrent call with the same txid recorded these members first.
      const fresh = (await listMembers(db, [submissionId])).get(submissionId) ?? team;
      const concurrentReply = await recordedReply(fresh, unread);
      if (concurrentReply) return concurrentReply;
      return NextResponse.json(
        { error: "conflict", message: "Bounty state changed concurrently. Re-fetch the bounty." },
        { status: 409 }
      );
    }

    logger.info(recorded.bountyPaid ? "bounty.paid" : "bounty.member_paid", {
      bountyId: bounty.id,
      canonicalTxid: verify.canonicalTxid,
      paidAt,
      members: recorded.recordedMembers,
    });

    const [fresh, freshMembers] = await Promise.all([
      getBounty(db, bounty.id),
      listMembers(db, [submissionId]),
    ]);
    const freshTeam = freshMembers.get(submissionId) ?? team;
    const payout = buildPayout(freshTeam);
    const held =
      !unread && payout.unpaid.length > 0 ? heldBack(await otherUnread(verify.canonicalTxid), payout) : null;
    return NextResponse.json({
      bounty: { ...fresh, status: bountyStatus(fresh!) },
      // Only the members this call recorded (one paid concurrently by another
      // txid is not claimed for this one).
      paidMembers: verify.matched
        .filter((m) => recorded.recordedMembers.includes(m.btcAddress))
        .map((m) => ({ btcAddress: m.btcAddress, stxAddress: m.stxAddress, amountSats: m.amount })),
      payout,
      ...(verify.underpaid.length > 0 && { underpaid: verify.underpaid }),
      ...(unread && payout.unpaid.length > 0 && unreadFields(unread)),
      ...held?.fields,
      message:
        payout.unpaid.length === 0
          ? "Every member is paid. The bounty is paid."
          : held
            ? `${payout.membersPaid} of ${payout.membersTotal} members paid. ${held.advice}`
          : unread
            ? `${payout.membersPaid} of ${payout.membersTotal} members paid so far. Hiro could not return all of this transaction's events, so it may also pay ${payout.unpaid
                .map((u) => u.stxAddress)
                .join(", ")}. ${unreadAdvice(unread)}`
            : `${payout.membersPaid} of ${payout.membersTotal} members paid. Still owed: ${payout.unpaid
                .map((u) => `${u.amountSats} sats to ${u.stxAddress}`)
                .join(", ")}. Send each with memo BNTY:${bounty.id}, then POST /paid with that txid.`,
    }, unreadHeaders(unread, payout.unpaid.length));
  } catch (e) {
    return NextResponse.json(
      { error: "internal", message: (e as Error).message },
      { status: 500 }
    );
  }
}
