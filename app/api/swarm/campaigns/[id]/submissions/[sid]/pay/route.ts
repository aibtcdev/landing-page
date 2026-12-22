/**
 * POST /api/swarm/campaigns/{id}/submissions/{sid}/pay  (Authorization: Bearer swm_...)
 * Body: { txid }. Sponsor records a direct on-chain payout to a verified agent.
 * Checks Hiro v3: confirmed transfer of the campaign's asset to the agent's
 * Stacks address for the exact reward amount with memo SWRM:{campaignId}.
 */
import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { fetchStacksTx, keyedHiroClient } from "@/lib/hiro/transactions";
import { bearer } from "@/lib/swarm/auth";
import { swarmDb } from "@/lib/swarm/data";
import { dbCheckManageToken, dbPayoutTarget, dbRecordPayout } from "@/lib/swarm/db";
import { TXID, checkPayout, hiroErrorToHttp, normaliseTxid } from "@/lib/swarm/fund";
import { limitSwarmWrite, readJsonObject, str } from "@/lib/swarm/http";
import { isStxAddress } from "@/lib/validation/stacks-address";

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string; sid: string }> }) {
  const limited = await limitSwarmWrite(req, "swarm-pay");
  if (limited) return limited;

  const { id, sid } = await params;
  const db = await swarmDb();
  if (!db) return fail(503, "Swarm storage is not configured on this deployment.");

  const read = await readJsonObject(req, 4_096);
  if (!read.ok) return read.response;
  const rawTxid = str(read.body.txid).trim();
  if (!TXID.test(rawTxid)) return fail(400, "txid must be a 64-character hex Stacks transaction id.");
  const txid = normaliseTxid(rawTxid);

  try {
    if (!(await dbCheckManageToken(db, id, bearer(req)))) {
      return fail(401, "This manage link is not valid for this campaign.");
    }

    const target = await dbPayoutTarget(db, sid);
    if (!target || target.campaign_id !== id) return fail(404, "Submission not found in this campaign.");
    if (target.status !== "verified" || target.payout_txid) return fail(409, "This entry is not verified-and-unpaid.");
    if (!target.agent_stx) return fail(409, "The agent has no Stacks address on record.");
    const creatorWallet =
      target.creator_address && isStxAddress(target.creator_address) ? target.creator_address : null;
    if (!creatorWallet && !target.source_post_id) return fail(409, "This campaign has no registered creator wallet.");

    let hiroKey: string | undefined;
    try {
      const { env } = await getCloudflareContext({ async: true });
      hiroKey = (env as CloudflareEnv & { HIRO_API_KEY?: string }).HIRO_API_KEY;
    } catch {
      // Outside Worker context (unit tests).
    }

    const txRead = await fetchStacksTx(keyedHiroClient(hiroKey), txid);
    if (!txRead.ok) {
      const err = hiroErrorToHttp(txRead.failure);
      return fail(err.status, err.error);
    }

    const problem = checkPayout(txRead.value, {
      ...(creatorWallet
        ? {
            payFrom: creatorWallet,
            payFromError: `Only the creator wallet (${creatorWallet}) can pay submissions for this swarm.`,
          }
        : {}),
      recipient: target.agent_stx,
      amountSats: target.amount_sats,
      campaignId: id,
      asset: target.asset,
    });
    if (problem) return fail(422, problem);

    const result = await dbRecordPayout(db, { submissionId: sid, txid, amountSats: target.amount_sats });
    if (result === "txid-used") return fail(409, "This transaction already paid another entry.");
    if (result === "not-payable") return fail(409, "This entry is not verified-and-unpaid.");
    return NextResponse.json({ ok: true, txid });
  } catch {
    return fail(503, "Campaign storage is unavailable right now. Try again shortly.");
  }
}
