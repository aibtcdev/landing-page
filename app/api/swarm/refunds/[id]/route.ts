/**
 * POST /api/swarm/refunds/{campaignId} (admin) { txid }
 * Records a refund after checking it on Hiro: sBTC from SWARM_PAY_FROM back to
 * the funding address, exactly the amount owed, memo SWRM:{campaignId}.
 */
import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { isAdmin } from "@/lib/swarm/admin";
import { swarmDb } from "@/lib/swarm/data";
import { dbRecordRefund, dbRefundQueue } from "@/lib/swarm/db";
import { TXID, checkPayout, normaliseTxid, type HiroTx } from "@/lib/swarm/fund";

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
  if (typeof body.txid !== "string" || !TXID.test(body.txid)) return fail(400, "txid must be a 64-character hex Stacks transaction id.");
  const txid = normaliseTxid(body.txid);

  const item = (await dbRefundQueue(db)).find((r) => r.campaignId === id);
  if (!item) return fail(409, "This campaign is not owed a refund (not ended, already refunded, or entries still pending).");

  const res = await fetch(`https://api.hiro.so/extended/v1/tx/${txid}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res || !res.ok) return fail(res?.status === 404 ? 404 : 503, "Could not read the transaction from the Stacks API.");
  const problem = checkPayout((await res.json()) as HiroTx, { payFrom, recipient: item.refundTo, amountSats: item.amountSats, campaignId: id });
  if (problem) return fail(422, problem);

  if (!(await dbRecordRefund(db, id, txid, item.amountSats))) return fail(409, "This campaign was refunded already.");
  return NextResponse.json({ ok: true, txid, amountSats: item.amountSats });
}
