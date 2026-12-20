/**
 * AIBTC Swarm: card funding through Stripe Checkout (raw HTTPS, no SDK).
 * Docs: https://docs.stripe.com/api/checkout/sessions/create (form fields),
 * https://docs.stripe.com/webhooks#verify-manually (Stripe-Signature: HMAC-SHA256
 * over `${t}.${rawBody}`, hex v1 values, 5-minute tolerance as in Stripe's libraries),
 * https://docs.stripe.com/checkout/fulfillment (fulfil on checkout.session.completed /
 * async_payment_succeeded when payment_status is "paid"; fulfilment must be idempotent).
 */

export const STRIPE_TOLERANCE_SECONDS = 300;

/** Sats -> US cents at `btcUsd`, rounded up so the platform never under-collects. */
export function satsToUsdCents(sats: number, btcUsd: number): number {
  return Math.ceil((sats * btcUsd * 100) / 100_000_000);
}

export function checkoutForm(p: {
  campaignId: string;
  title: string;
  usdCents: number;
  totalSats: number;
  btcUsd: number;
  successUrl: string;
  cancelUrl: string;
}): URLSearchParams {
  const f = new URLSearchParams();
  f.set("mode", "payment");
  f.set("success_url", p.successUrl);
  f.set("cancel_url", p.cancelUrl);
  f.set("client_reference_id", p.campaignId);
  f.set("line_items[0][quantity]", "1");
  f.set("line_items[0][price_data][currency]", "usd");
  f.set("line_items[0][price_data][unit_amount]", String(p.usdCents));
  f.set("line_items[0][price_data][product_data][name]", `AIBTC Swarm: ${p.title}`.slice(0, 250));
  f.set("metadata[campaign_id]", p.campaignId);
  f.set("metadata[quote_cents]", String(p.usdCents));
  f.set("metadata[quote_sats]", String(p.totalSats));
  f.set("metadata[btc_usd]", String(p.btcUsd));
  return f;
}

function hex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Verifies a Stripe-Signature header against the raw body. */
export async function verifyStripeSignature(header: string | null, rawBody: string, secret: string, now: Date = new Date()): Promise<boolean> {
  if (!header || !secret) return false;
  let t = "";
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    const v = part.slice(i + 1).trim();
    if (k === "t") t = v;
    else if (k === "v1") v1.push(v);
  }
  if (!/^\d+$/.test(t) || v1.length === 0) return false;
  if (Math.abs(now.getTime() / 1000 - Number(t)) > STRIPE_TOLERANCE_SECONDS) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const expected = hex(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${rawBody}`)));
  return v1.some((sig) => {
    if (sig.length !== expected.length) return false;
    let diff = 0;
    for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
    return diff === 0;
  });
}

export interface StripeSession {
  id?: string;
  payment_status?: string;
  currency?: string;
  amount_total?: number;
  payment_intent?: string | null;
  client_reference_id?: string | null;
  metadata?: Record<string, string>;
}

/** The campaign a paid session funds, or why it does not. */
export function fundingFromSession(s: StripeSession): { ok: true; campaignId: string; sessionId: string; cents: number } | { ok: false; reason: string } {
  if (s.payment_status !== "paid") return { ok: false, reason: `payment_status is ${s.payment_status}` };
  const campaignId = s.metadata?.campaign_id ?? s.client_reference_id ?? "";
  if (!/^sw_[a-z0-9]{6,12}$/.test(campaignId)) return { ok: false, reason: "no campaign id" };
  if (s.currency !== "usd") return { ok: false, reason: `currency ${s.currency}` };
  const quoted = Number(s.metadata?.quote_cents);
  if (!Number.isFinite(quoted) || typeof s.amount_total !== "number" || s.amount_total < quoted) {
    return { ok: false, reason: "amount below the quote" };
  }
  if (!s.id) return { ok: false, reason: "no session id" };
  return { ok: true, campaignId, sessionId: s.id, cents: s.amount_total };
}
