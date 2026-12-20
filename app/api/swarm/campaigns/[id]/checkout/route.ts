/**
 * POST /api/swarm/campaigns/{id}/checkout -> { url } of a Stripe Checkout page
 * for the campaign total in USD at the current BTC price. Test keys only unless
 * SWARM_STRIPE_LIVE=1. The campaign goes live from the webhook, not from here.
 */
import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { SITE_ORIGIN } from "@/lib/swarm/agent-api";
import { swarmDb } from "@/lib/swarm/data";
import { dbCampaignDuration, dbGetCampaign } from "@/lib/swarm/db";
import { getBtcUsd } from "@/lib/swarm/rate";
import { checkoutForm, satsToUsdCents } from "@/lib/swarm/stripe";
import { needsFunding } from "@/lib/swarm/taste";

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { env } = await getCloudflareContext({ async: true });
  const e = env as CloudflareEnv & { STRIPE_SECRET_KEY?: string; SWARM_STRIPE_LIVE?: string };
  const key = e.STRIPE_SECRET_KEY ?? "";
  if (!key) return fail(503, "Card payments are not open on this deployment yet.");
  if (!key.startsWith("sk_test_") && e.SWARM_STRIPE_LIVE !== "1") return fail(503, "Card payments are in test mode only here.");
  const db = await swarmDb();
  if (!db) return fail(503, "Swarm storage is not configured on this deployment.");

  const [campaign, meta] = await Promise.all([dbGetCampaign(db, id), dbCampaignDuration(db, id)]).catch(() => [null, null] as const);
  if (!campaign || !meta || campaign.id !== id) return fail(404, "Campaign not found.");
  if (!needsFunding(campaign)) return fail(409, "This campaign is not awaiting payment.");

  const rate = await getBtcUsd();
  if (!rate) return fail(503, "Could not get a BTC price right now. Try again shortly.");
  const usdCents = satsToUsdCents(meta.totalSats, rate);
  const form = checkoutForm({
    campaignId: id,
    title: campaign.title,
    usdCents,
    totalSats: meta.totalSats,
    btcUsd: rate,
    successUrl: `${SITE_ORIGIN}/swarm/${campaign.slug}?paid=card`,
    cancelUrl: `${SITE_ORIGIN}/swarm/new`,
  });
  const res = await fetch("https://api.stripe.com/v1/checkout/sessions", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded", "Idempotency-Key": `swarm-${id}-${usdCents}` },
    body: form.toString(),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => null);
  const body = (await res?.json().catch(() => null)) as { url?: string; error?: { message?: string } } | null;
  if (!res?.ok || !body?.url) return fail(502, body?.error?.message ? `Stripe: ${body.error.message}` : "Could not start the card payment.");
  return NextResponse.json({ url: body.url, usdCents, btcUsd: rate });
}
