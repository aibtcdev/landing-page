/**
 * POST /api/swarm/payouts/{submissionId} (admin) { txid }
 * Records a payout after checking the transfer on Hiro: sBTC from SWARM_PAY_FROM
 * to the agent's Stacks address, exactly the reward, memo SWRM:{campaignId}.
 */
import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { fetchStacksTx, keyedHiroClient } from "@/lib/hiro/transactions";
import { isAdmin } from "@/lib/swarm/admin";
import { swarmDb } from "@/lib/swarm/data";
import { dbPayoutTarget, dbRecordPayout } from "@/lib/swarm/db";
import { TXID, checkPayout, hiroErrorToHttp, normaliseTxid } from "@/lib/swarm/fund";

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request, { params }: { params: Promise<{ sid: string }> }) {
  if (!(await isAdmin(req))) return fail(401, "Not authorised.");
  const { sid } = await params;
  const db = await swarmDb();
  if (!db) return fail(503, "Swarm storage is not configured.");
  const { env } = await getCloudflareContext({ async: true });
  const payFrom = (env as CloudflareEnv & { SWARM_PAY_FROM?: string }).SWARM_PAY_FROM;
  if (!payFrom) return fail(503, "SWARM_PAY_FROM is not set.");

  const body = (await req.json().catch(() => ({}))) as { txid?: unknown };
  if (typeof body.txid !== "string" || !TXID.test(body.txid)) return fail(400, "txid must be a 64-character hex Stacks transaction id.");
  const txid = normaliseTxid(body.txid);

  const target = await dbPayoutTarget(db, sid);
  if (!target) return fail(404, "Submission not found.");
  if (target.status !== "verified" || target.payout_txid) return fail(409, "This entry is not verified-and-unpaid.");
  if (target.taste_sats == null && !target.has_funding) {
    return fail(409, "This campaign is sponsor-paid directly and has no platform-custodied funding.");
  }
  if (!target.agent_stx) return fail(409, "The agent has no Stacks address on record.");

  const hiroKey = (env as CloudflareEnv & { HIRO_API_KEY?: string }).HIRO_API_KEY;
  const txRead = await fetchStacksTx(keyedHiroClient(hiroKey), txid);
  if (!txRead.ok) {
    const err = hiroErrorToHttp(txRead.failure);
    return fail(err.status, err.error);
  }
  const problem = checkPayout(txRead.value, {
    payFrom,
    recipient: target.agent_stx,
    amountSats: target.amount_sats,
    campaignId: target.campaign_id,
    asset: target.asset,
  });
  if (problem) return fail(422, problem);

  const result = await dbRecordPayout(db, { submissionId: sid, txid, amountSats: target.amount_sats });
  if (result === "txid-used") return fail(409, "This transaction already paid another entry.");
  if (result === "not-payable") return fail(409, "This entry is not verified-and-unpaid.");
  return NextResponse.json({ ok: true, txid });
}
