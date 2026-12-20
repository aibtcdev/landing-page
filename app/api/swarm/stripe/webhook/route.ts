/**
 * POST /api/swarm/stripe/webhook: Stripe events. Verifies Stripe-Signature on the
 * raw body, then funds the campaign on a paid checkout.session.completed or
 * checkout.session.async_payment_succeeded. Idempotent: the session id is the
 * funding txid (primary key), so a repeated event is a no-op.
 */
import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { swarmDb } from "@/lib/swarm/data";
import { dbCampaignDuration, dbFundCampaign } from "@/lib/swarm/db";
import { fundingFromSession, verifyStripeSignature, type StripeSession } from "@/lib/swarm/stripe";

const FUNDING_EVENTS = new Set(["checkout.session.completed", "checkout.session.async_payment_succeeded"]);

export async function POST(req: Request) {
  const { env } = await getCloudflareContext({ async: true });
  const secret = (env as CloudflareEnv & { STRIPE_WEBHOOK_SECRET?: string }).STRIPE_WEBHOOK_SECRET ?? "";
  const raw = await req.text();
  if (!(await verifyStripeSignature(req.headers.get("stripe-signature"), raw, secret))) {
    return NextResponse.json({ error: "Bad signature." }, { status: 400 });
  }
  const event = JSON.parse(raw) as { type?: string; data?: { object?: StripeSession } };
  if (!event.type || !FUNDING_EVENTS.has(event.type)) return NextResponse.json({ received: true, ignored: event.type });

  const f = fundingFromSession(event.data?.object ?? {});
  if (!f.ok) return NextResponse.json({ received: true, skipped: f.reason });
  const db = await swarmDb();
  if (!db) return NextResponse.json({ error: "Storage unavailable." }, { status: 503 }); // Stripe retries
  const meta = await dbCampaignDuration(db, f.campaignId);
  if (!meta) return NextResponse.json({ received: true, skipped: "unknown campaign" });
  const result = await dbFundCampaign(db, {
    campaignId: f.campaignId,
    txid: f.sessionId,
    asset: "card-usd-cents",
    amount: BigInt(f.cents),
    sender: `stripe:${event.data?.object?.payment_intent ?? f.sessionId}`,
    durationDays: meta.durationDays,
  });
  return NextResponse.json({ received: true, result });
}
