/**
 * POST /api/swarm/refunds/{campaignId} (admin) { txid }
 * Records a refund after checking it on Hiro v3: sBTC, STX, or USDCx from
 * SWARM_PAY_FROM back to the funding address, exact amount, memo SWRM:{campaignId}.
 */
import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { fetchStacksTx, keyedHiroClient } from "@/lib/hiro/transactions";
import { isAdmin } from "@/lib/swarm/admin";
import { swarmDb } from "@/lib/swarm/data";
import { dbRecordRefund, dbRefundQueue } from "@/lib/swarm/db";
import { TXID, checkPayout, hiroErrorToHttp, normaliseTxid } from "@/lib/swarm/fund";

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  if (!(await isAdmin(req))) return fail(401, "Not authorised.");
  const { id } = await params;
  const db = await swarmDb();
  if (!db) return fail(503, "Swarm storage is not configured.");
  const { env } = await getCloudflareContext({ async: true });
  const payFrom = (env as CloudflareEnv & { SWARM_PAY_FROM?: string }).SWARM_PAY_FROM;
  if (!payFrom) return fail(503, "SWARM_PAY_FROM is not set.");

  const body = (await req.json().catch(() => ({}))) as { txid?: unknown };
  if (typeof body.txid !== "string" || !TXID.test(body.txid)) {
    return fail(400, "txid must be a 64-character hex Stacks transaction id.");
  }
  const txid = normaliseTxid(body.txid);

  const item = (await dbRefundQueue(db)).find((r) => r.campaignId === id);
  if (!item) return fail(409, "This campaign is not owed a refund (not ended, already refunded, or entries still pending).");

  const hiroKey = (env as CloudflareEnv & { HIRO_API_KEY?: string }).HIRO_API_KEY;
  const txRead = await fetchStacksTx(keyedHiroClient(hiroKey), txid);
  if (!txRead.ok) {
    const err = hiroErrorToHttp(txRead.failure);
    return fail(err.status, err.error);
  }
  const problem = checkPayout(txRead.value, {
    payFrom,
    recipient: item.refundTo,
    amountSats: item.amountSats,
    campaignId: id,
    asset: item.asset,
  });
  if (problem) return fail(422, problem);

  const recorded = await dbRecordRefund(db, id, txid, item.amountSats);
  if (recorded === "txid-used") return fail(409, "This refund transaction id is already recorded on another campaign.");
  if (recorded === "already-refunded") return fail(409, "This campaign was refunded already.");
  return NextResponse.json({ ok: true, txid, amountSats: item.amountSats });
}
