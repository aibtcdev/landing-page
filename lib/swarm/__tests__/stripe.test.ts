import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { checkoutForm, fundingFromSession, satsToUsdCents, verifyStripeSignature } from "../stripe";

const SECRET = "whsec_test_secret";
const body = JSON.stringify({ type: "checkout.session.completed" });
const sign = (t: number, payload = body, secret = SECRET) => createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex");

describe("verifyStripeSignature", () => {
  const now = new Date("2026-12-17T20:00:00Z");
  const t = Math.floor(now.getTime() / 1000);
  it("accepts a valid v1 (also among several, ignoring v0)", async () => {
    expect(await verifyStripeSignature(`t=${t},v1=${sign(t)}`, body, SECRET, now)).toBe(true);
    expect(await verifyStripeSignature(`t=${t}, v0=abc, v1=${"0".repeat(64)}, v1=${sign(t)}`, body, SECRET, now)).toBe(true);
  });
  it("rejects a changed body, wrong secret, stale timestamp and missing parts", async () => {
    expect(await verifyStripeSignature(`t=${t},v1=${sign(t)}`, body + " ", SECRET, now)).toBe(false);
    expect(await verifyStripeSignature(`t=${t},v1=${sign(t, body, "whsec_other")}`, body, SECRET, now)).toBe(false);
    expect(await verifyStripeSignature(`t=${t - 301},v1=${sign(t - 301)}`, body, SECRET, now)).toBe(false);
    expect(await verifyStripeSignature(`v1=${sign(t)}`, body, SECRET, now)).toBe(false);
    expect(await verifyStripeSignature(null, body, SECRET, now)).toBe(false);
  });
});

describe("checkout pieces", () => {
  it("rounds the USD quote up", () => {
    expect(satsToUsdCents(220_000, 100_000)).toBe(22_000);
    expect(satsToUsdCents(1, 100_000)).toBe(1);
  });
  it("builds the documented form fields", () => {
    const f = checkoutForm({ campaignId: "sw_abc123", title: "T", usdCents: 22000, totalSats: 220000, btcUsd: 100000, successUrl: "https://s", cancelUrl: "https://c" });
    expect(f.get("mode")).toBe("payment");
    expect(f.get("line_items[0][price_data][unit_amount]")).toBe("22000");
    expect(f.get("metadata[campaign_id]")).toBe("sw_abc123");
  });
  it("funds only paid USD sessions at or above the quote", () => {
    const s = { id: "cs_test_1", payment_status: "paid", currency: "usd", amount_total: 22000, metadata: { campaign_id: "sw_abc123", quote_cents: "22000" } };
    expect(fundingFromSession(s)).toEqual({ ok: true, campaignId: "sw_abc123", sessionId: "cs_test_1", cents: 22000 });
    expect(fundingFromSession({ ...s, payment_status: "unpaid" }).ok).toBe(false);
    expect(fundingFromSession({ ...s, amount_total: 21999 }).ok).toBe(false);
    expect(fundingFromSession({ ...s, currency: "eur" }).ok).toBe(false);
  });
});
