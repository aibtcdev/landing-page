/**
 * The team-aware pieces of a bounty detail view, shared by the detail API
 * route and the /bounties/[id] page so the two never disagree.
 */

import { DETAIL_SUBMISSIONS_PAGE, SBTC_CONTRACT_MAINNET } from "./constants";
import {
  buildPayout,
  getSubmission,
  listSubmissionsForBounty,
  listUnreadPayouts,
  withTeams,
  type UnreadPayout,
} from "./d1-helpers";
import { buildExpectedMemo } from "./txid-verify";
import {
  bountyStatus,
  type BountyPaymentHint,
  type BountyPayout,
  type BountyRecord,
  type BountyStatus,
  type BountySubmission,
  type BountyTeamPaymentGuard,
  type BountyWinner,
} from "./types";

export interface BountyDetailParts {
  status: BountyStatus;
  /** First page of submissions (oldest first), each with its team. */
  submissions: BountySubmission[];
  submissionCount: number;
  submissionsNextOffset: number | null;
  winner?: BountyWinner;
  /** Payout progress of the winning submission, once one is accepted. */
  payout?: BountyPayout;
  /**
   * One transfer per unpaid member while status is winner-announced. Empty
   * while `unreadPayouts` is set: those members may already be paid.
   */
  payments?: BountyPaymentHint[];
  /**
   * Solo winner: the single transfer, kept for older clients.
   * Team winner: `{ split: true, see: "payments" }` so older clients reading
   * `payment.recipientStxAddress` fail loudly instead of paying only the lead.
   */
  payment?: BountyPaymentHint | BountyTeamPaymentGuard;
  /**
   * Payout txids /paid could not read to the end (#1165). Any of them may also
   * pay the members in `payout.unpaid`, so they are left out of `payments`
   * until a later /paid of the same txid reads it all.
   */
  unreadPayouts?: UnreadPayout[];
  /**
   * The unread-payout markers could not be read, so it is unknown whether a
   * payout tx already covers the unpaid members: `payments` is empty. Retry
   * the detail read before paying anyone.
   */
  paymentsUnavailable?: true;
}

/**
 * THE payment hint shape: one sBTC transfer per member still owed (recipient,
 * amount, memo, contract). Used by the detail view and the /accept response so
 * both describe payments the same way.
 */
export function buildPaymentHints(
  bountyId: string,
  owed: { btcAddress: string; stxAddress: string; amountSats: number }[]
): BountyPaymentHint[] {
  const memo = buildExpectedMemo(bountyId);
  return owed.map((u) => ({
    expectedMemo: memo.ascii,
    expectedMemoHex: memo.hex,
    recipientStxAddress: u.stxAddress,
    recipientBtcAddress: u.btcAddress,
    amountSats: u.amountSats,
    sbtcContract: SBTC_CONTRACT_MAINNET,
  }));
}

export async function loadBountyDetail(
  db: D1Database,
  bounty: BountyRecord,
  now: Date = new Date()
): Promise<BountyDetailParts> {
  const status = bountyStatus(bounty, now);

  // The inline page is the OLDEST submissions (created_at ASC), so once a
  // bounty passes the page size the newest entries are not in this response.
  // `submissionsNextOffset` tells a poster to page through
  // /api/bounties/{id}/submissions instead of judging from this page alone.
  const page = await listSubmissionsForBounty(
    db,
    bounty.id,
    DETAIL_SUBMISSIONS_PAGE,
    0,
    bounty.submissionCount
  );
  const submissionCount = page.total;
  // A full page with more counted behind it means there is a next page. A
  // short page is the end even if the stored count says otherwise.
  const submissionsNextOffset =
    page.submissions.length === DETAIL_SUBMISSIONS_PAGE && page.submissions.length < submissionCount
      ? page.submissions.length
      : null;

  // The winning submission may sit past the inline page; load it with its team.
  let winningSub = bounty.acceptedSubmissionId
    ? page.submissions.find((s) => s.id === bounty.acceptedSubmissionId)
    : undefined;
  if (bounty.acceptedSubmissionId && !winningSub) {
    winningSub = (await getSubmission(db, bounty.acceptedSubmissionId)) ?? undefined;
  }
  const withTeam = await withTeams(
    db,
    winningSub && !page.submissions.includes(winningSub)
      ? [...page.submissions, winningSub]
      : page.submissions
  );
  const submissions = withTeam.slice(0, page.submissions.length);
  const winnerSub = bounty.acceptedSubmissionId
    ? withTeam.find((s) => s.id === bounty.acceptedSubmissionId)
    : undefined;

  const parts: BountyDetailParts = { status, submissions, submissionCount, submissionsNextOffset };
  if (!winnerSub || !bounty.acceptedAt) return parts;

  const team = winnerSub.team ?? [];
  parts.winner = {
    submissionId: winnerSub.id,
    submitterBtcAddress: winnerSub.submitterBtcAddress,
    submitterStxAddress: winnerSub.submitterStxAddress,
    ...(winnerSub.contentUrl && { contentUrl: winnerSub.contentUrl }),
    message: winnerSub.message,
    acceptedAt: bounty.acceptedAt,
    team,
  };
  parts.payout = buildPayout(team);

  if (status === "winner-announced") {
    // A partly read payout tx may also pay the members still unpaid (every
    // one of them was a recipient it was checked for), so none of them is
    // listed as owed while its marker is set: the poster would pay twice.
    // A failed read (D1 error, 033 not applied) fails closed: no hints, and a
    // flag that says so, but the rest of the detail still loads.
    const unread =
      parts.payout.unpaid.length > 0 ? await listUnreadPayouts(db, winnerSub.id).catch(() => null) : [];
    if (unread === null) {
      parts.paymentsUnavailable = true;
      parts.payments = [];
    } else if (unread.length > 0) {
      parts.unreadPayouts = unread;
      parts.payments = [];
    } else {
      parts.payments = buildPaymentHints(bounty.id, parts.payout.unpaid);
      if (team.length === 1 && parts.payments.length === 1) {
        parts.payment = parts.payments[0];
      } else if (team.length > 1 && parts.payments.length > 0) {
        parts.payment = { split: true, see: "payments" };
      }
    }
  }
  return parts;
}
