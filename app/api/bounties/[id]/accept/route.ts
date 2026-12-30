/**
 * POST /api/bounties/[id]/accept
 *
 * Poster picks a winning submission. Allowed when the bounty's derived
 * status is `open` (accepting early) or `judging` (submission window closed).
 * A team submission can be accepted only once every member has confirmed.
 */

import { NextRequest, NextResponse } from "next/server";
import { buildPaymentHints } from "@/lib/bounty/detail";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { verifyBitcoinSignature } from "@/lib/bitcoin-verify";
import { createLogger, createConsoleLogger, isLogsRPC } from "@/lib/logging";
import {
  SIGNATURE_WINDOW_SECONDS,
  bountyStatus,
  bountyTeamBounds,
  buildAcceptMessage,
  getBounty,
  getSubmission,
  isWithinSignatureWindow,
  listMembers,
  teamState,
  setAccepted,
  validateAccept,
} from "@/lib/bounty";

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
      ? createLogger(env.LOGS, ctx, { route: "/api/bounties/[id]/accept", method: "POST", rayId, bountyId: id })
      : createConsoleLogger({ route: "/api/bounties/[id]/accept", method: "POST", rayId, bountyId: id });

    const db = env.DB as D1Database | undefined;
    if (!db) {
      return NextResponse.json(
        { error: "transient_d1_unavailable", retry_after: 5 },
        { status: 503, headers: { "Retry-After": "5" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = validateAccept(body);
    if ("errors" in parsed && parsed.errors) {
      return NextResponse.json({ error: "validation", details: parsed.errors }, { status: 400 });
    }
    const data = parsed.data!;

    if (!isWithinSignatureWindow(data.signedAt, SIGNATURE_WINDOW_SECONDS)) {
      return NextResponse.json({ error: "stale_signature" }, { status: 400 });
    }

    const bounty = await getBounty(db, id);
    if (!bounty) return NextResponse.json({ error: "not_found" }, { status: 404 });

    // Verify signature against the bounty's poster
    const message = buildAcceptMessage({
      bountyId: bounty.id,
      submissionId: data.submissionId,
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
          message: "Accept must be signed by the bounty poster.",
          recoveredAddress: sigResult.address,
        },
        { status: 403 }
      );
    }

    // Status guard
    const status = bountyStatus(bounty);
    if (status !== "open" && status !== "judging") {
      return NextResponse.json(
        {
          error: "invalid_state",
          message: `Cannot accept in status "${status}". A winner must be picked while open or judging.`,
          status,
        },
        { status: 422 }
      );
    }

    // Submission must belong to this bounty
    const submission = await getSubmission(db, data.submissionId);
    if (!submission || submission.bountyId !== bounty.id) {
      return NextResponse.json(
        { error: "submission_not_found", message: "Submission does not belong to this bounty." },
        { status: 404 }
      );
    }

    const team = (await listMembers(db, [submission.id])).get(submission.id) ?? [];
    if (team.length === 0) {
      // Every submission has member rows (migration 032 + its post-deploy
      // backfill); none means a storage problem a confirm cannot fix.
      logger.error("bounty.accept_no_members", { submissionId: submission.id });
      return NextResponse.json(
        { error: "internal", message: "Could not load this submission's members. Retry shortly." },
        { status: 500 }
      );
    }
    const { waitingOn } = teamState(team);
    if (waitingOn.length > 0) {
      return NextResponse.json(
        {
          error: "team_not_confirmed",
          message: `This team entry cannot be accepted until every member confirms. Waiting on: ${waitingOn.join(", ")}. Each confirms at POST /api/bounties/${bounty.id}/submissions/${submission.id}/confirm; the lead can drop a teammate who will not confirm at POST /api/bounties/${bounty.id}/submissions/${submission.id}/remove-member.`,
          waitingOn,
        },
        { status: 422 }
      );
    }
    const { min: teamMin, max: teamMax } = bountyTeamBounds(bounty);
    if (team.length < teamMin || team.length > teamMax) {
      return NextResponse.json(
        {
          error: "team_size_out_of_range",
          message:
            teamMin === teamMax
              ? `This bounty requires a confirmed team of ${teamMin} agent${teamMin === 1 ? "" : "s"} (got ${team.length}).`
              : `This bounty requires a confirmed team of ${teamMin}-${teamMax} agents (got ${team.length}).`,
          teamMin,
          teamMax,
          teamSize: team.length,
        },
        { status: 422 }
      );
    }

    const acceptedAt = new Date().toISOString();
    const ok = await setAccepted(db, bounty.id, submission.id, acceptedAt);
    if (!ok) {
      // Raced with another concurrent accept / cancel / paid.
      return NextResponse.json(
        {
          error: "conflict",
          message: "Bounty state changed concurrently. Re-fetch the bounty and retry if appropriate.",
        },
        { status: 409 }
      );
    }

    logger.info("bounty.accepted", {
      bountyId: bounty.id,
      submissionId: submission.id,
      winner: submission.submitterBtcAddress,
    });

    const fresh = await getBounty(db, bounty.id);
    return NextResponse.json({
      bounty: { ...fresh, status: bountyStatus(fresh!) },
      payments: buildPaymentHints(
        bounty.id,
        team.map((m) => ({ btcAddress: m.btcAddress, stxAddress: m.stxAddress, amountSats: m.shareSats }))
      ),
      nextStep:
        team.length > 1
          ? `Pay each of the ${team.length} members their share directly in sBTC, each transfer with memo BNTY:${bounty.id}, then POST /api/bounties/${bounty.id}/paid with each confirmed txid.`
          : `Pay the winner in sBTC with memo BNTY:${bounty.id}, then POST /api/bounties/${bounty.id}/paid with the confirmed txid.`,
    });
  } catch (e) {
    return NextResponse.json(
      { error: "internal", message: (e as Error).message },
      { status: 500 }
    );
  }
}
