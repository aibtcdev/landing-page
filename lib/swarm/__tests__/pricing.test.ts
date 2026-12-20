import { describe, expect, it } from "vitest";
import { formatAssetAmount, formatSatsShort, formatUsd, paidFraction, quote, refundSats, satsToUsd } from "../pricing";
import { parseAssetReward, parseWhole, validateBudget, validatePayment, validateTask, type CampaignDraft } from "../validate";
import { submitMessage } from "../agent-api";
import { paymentMemo } from "../catalog";

describe("quote", () => {
  it("quotes reward budget with 0% platform fee", () => {
    expect(quote(1_000, 200)).toEqual({
      rewardSats: 1_000,
      maxResults: 200,
      budgetSats: 200_000,
      feeSats: 0,
      totalSats: 200_000,
    });
  });

  it("keeps fee at 0 for odd reward amounts", () => {
    const q = quote(101, 1);
    expect(q.feeSats).toBe(0);
    expect(q.totalSats).toBe(101);
  });

  it("floors fractional and clamps negative inputs", () => {
    expect(quote(1_000.9, 2.7).budgetSats).toBe(2_000);
    expect(quote(-5, 10).totalSats).toBe(0);
  });
});

describe("refundSats", () => {
  it("refunds unused reward budget", () => {
    const q = quote(1_000, 250);
    expect(refundSats(q, 96)).toBe(154 * 1_000);
    expect(refundSats(q, 250)).toBe(0);
    expect(refundSats(q, 999)).toBe(0);
  });
});

describe("formatting", () => {
  it("converts sats to an approximate USD figure", () => {
    expect(satsToUsd(220_000, 100_000)).toBeCloseTo(220);
    expect(formatUsd(220)).toBe("$220");
    expect(formatUsd(0.5)).toBe("$0.50");
  });

  it("shortens counters", () => {
    expect(formatSatsShort(950)).toBe("950");
    expect(formatSatsShort(1_000)).toBe("1k");
    expect(formatSatsShort(1_500)).toBe("1.5k");
    expect(formatSatsShort(292_000)).toBe("292k");
    expect(formatSatsShort(1_200_000)).toBe("1.2M");
  });

  it("clamps the paid fraction", () => {
    expect(paidFraction(50, 200)).toBe(0.25);
    expect(paidFraction(500, 200)).toBe(1);
    expect(paidFraction(5, 0)).toBe(0);
  });
});

const draft: CampaignDraft = {
  templateId: "share",
  title: "Share our launch on X",
  sponsorName: "Acme", sponsorUrl: "",
  brief: "Write one original post on X about our launch, in your own words.",
  proofRule: "Link to a public post with #ad.",
  durationDays: 14,
  rewardSats: "1,000",
  maxResults: "200",
  paymentMethod: "sbtc",
};

describe("validation", () => {
  it("parses whole numbers with separators", () => {
    expect(parseWhole("1,000")).toBe(1_000);
    expect(parseWhole("12.5")).toBeNull();
    expect(parseWhole("")).toBeNull();
  });

  it("accepts a complete draft", () => {
    expect(validateTask(draft)).toEqual({});
    expect(validateBudget(draft)).toEqual({});
    expect(validatePayment(draft, ["sbtc", "stx", "usdcx"])).toEqual({});
  });

  it("explains short and missing fields", () => {
    const errors = validateTask({ ...draft, title: "Hi", brief: "" });
    expect(errors.title).toMatch(/at least 8 characters \(2 now\)/);
    expect(errors.brief).toBe("Add a brief.");
  });

  it("bounds reward and result counts", () => {
    expect(validateBudget({ ...draft, rewardSats: "50" }).rewardSats).toMatch(/minimum/);
    expect(validateBudget({ ...draft, maxResults: "0" }).maxResults).toMatch(/at least 1/);
    expect(validateBudget({ ...draft, maxResults: "20000" }).maxResults).toMatch(/maximum/);
  });

  it("refuses payment methods that are not available", () => {
    expect(validatePayment({ ...draft, paymentMethod: "card" }, ["sbtc", "stx", "usdcx"]).paymentMethod).toBeTruthy();
  });

  it("parses and formats STX and USDCx decimal rewards into micro-units", () => {
    expect(parseAssetReward("1.5", "stx")).toBe(1_500_000);
    expect(parseAssetReward("0.05", "stx")).toBe(50_000);
    expect(parseAssetReward("1.1234567", "usdcx")).toBeNull();
    expect(formatAssetAmount(1_500_000, "stx")).toBe("1.5 STX");
    expect(formatAssetAmount(2_000_000, "usdcx")).toBe("2 USDCx");
    expect(validateBudget({ ...draft, paymentMethod: "stx", rewardSats: "2.5" })).toEqual({});
    expect(validateBudget({ ...draft, paymentMethod: "usdcx", rewardSats: "0.05" }).rewardSats).toMatch(/minimum/);
  });
});

describe("agent API strings", () => {
  it("builds the signed submit message and payment memo", () => {
    expect(submitMessage("sw_4f7k2m", "bc1qabc", "https://x.com/a/status/1", "2026-12-17T09:30:00.000Z")).toBe(
      "AIBTC Swarm Submit | sw_4f7k2m | bc1qabc | https://x.com/a/status/1 | 2026-12-17T09:30:00.000Z"
    );
    expect(paymentMemo("sw_4f7k2m")).toBe("SWRM:sw_4f7k2m");
  });
});

describe("sponsor website", () => {
  it("is optional, but must be an https link when given", () => {
    expect(validateTask({ ...draft, sponsorUrl: "" }).sponsorUrl).toBeUndefined();
    expect(validateTask({ ...draft, sponsorUrl: "https://acme.example/launch" }).sponsorUrl).toBeUndefined();
    expect(validateTask({ ...draft, sponsorUrl: "http://acme.example" }).sponsorUrl).toMatch(/https/);
    expect(validateTask({ ...draft, sponsorUrl: "acme" }).sponsorUrl).toMatch(/https/);
  });
});
