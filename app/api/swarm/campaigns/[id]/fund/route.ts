/**
 * POST /api/swarm/campaigns/{id}/fund  { txid }
 * Checks the Stacks transaction on Hiro: a confirmed sBTC transfer of at least
 * the campaign total to SWARM_PAY_TO with memo SWRM:{id}. On success the
 * campaign goes live and its end date is set from the funding time. A live
 * taste swarm is topped up the same way (full plan); it keeps its start date.
 */
import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { dbCampaignDuration, dbFundCampaign, dbGetCampaign } from "@/lib/swarm/db";
import { swarmDb } from "@/lib/swarm/data";
import { TXID, checkFunding, normaliseTxid, type HiroTx } from "@/lib/swarm/fund";
import { needsFunding } from "@/lib/swarm/taste";

const HIRO_TX = "https://api.hiro.so/extended/v1/tx/";

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await swarmDb();
  if (!db) return fail(503, "Swarm storage is not configured on this deployment.");
  const { env } = await getCloudflareContext({ async: true });
  const payTo = (env as CloudflareEnv & { SWARM_PAY_TO?: string }).SWARM_PAY_TO;
  if (!payTo) return fail(503, "Payments are not open on this deployment yet, so nothing can be funded.");

  let txid = "";
  try {
    const body = (await req.json()) as { txid?: unknown };
    txid = typeof body.txid === "string" ? body.txid.trim() : "";
  } catch {
    return fail(400, "Body must be JSON: { txid }.");
  }
  if (!TXID.test(txid)) return fail(400, "txid must be a 64-character hex Stacks transaction id.");
  txid = normaliseTxid(txid);

  let campaign, meta;
  try {
    [campaign, meta] = await Promise.all([dbGetCampaign(db, id), dbCampaignDuration(db, id)]);
  } catch {
    return fail(503, "Campaign storage is unavailable right now. Try again shortly.");
  }
  if (!campaign || !meta || campaign.id !== id) return fail(404, "Campaign not found. Use the campaign id (sw_...).");
  if (campaign.funded && campaign.status === "live") return NextResponse.json({ campaign, alreadyFunded: true });
  if (!needsFunding(campaign)) return fail(409, "This campaign is not awaiting payment.");

  const headers: Record<string, string> = { Accept: "application/json" };
  const hiroKey = (env as CloudflareEnv & { HIRO_API_KEY?: string }).HIRO_API_KEY;
  if (hiroKey) headers["x-api-key"] = hiroKey;
  let tx: HiroTx;
  try {
    const res = await fetch(HIRO_TX + txid, { headers, signal: AbortSignal.timeout(10_000) });
    if (res.status === 404) return fail(404, "Transaction not found yet. If you just sent it, wait a minute and try again.");
    if (!res.ok) return fail(503, "Could not reach the Stacks API right now. Try again shortly.");
    tx = (await res.json()) as HiroTx;
  } catch {
    return fail(503, "Could not reach the Stacks API right now. Try again shortly.");
  }

  const check = checkFunding(tx, campaign.id, meta.totalSats, payTo);
  if (!check.ok) return fail(check.status, check.error);

  const result = await dbFundCampaign(db, { campaignId: campaign.id, ...check.funding, durationDays: meta.durationDays });
  if (result === "txid-used") return fail(409, "This transaction has already been used to fund a campaign.");
  if (result === "not-awaiting") return fail(409, "This campaign is not awaiting payment.");
  return NextResponse.json({ campaign: await dbGetCampaign(db, campaign.id), funded: { txid, amount: check.funding.amount.toString() } });
}
