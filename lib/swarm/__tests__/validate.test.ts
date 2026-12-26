import { describe, expect, it } from "vitest";
import {
  DURATION_MAX_DAYS,
  DURATION_MIN_DAYS,
  lengthError,
  parseAssetReward,
  parseWhole,
  summaryFromBrief,
  validateLink,
  validateTask,
  type CampaignDraft,
} from "../validate";

describe("lengthError", () => {
  it("asks for empty and whitespace-only fields", () => {
    expect(lengthError("title", "", 8, 80)).toBe("Add a title.");
    expect(lengthError("brief", "   ", 40, 2_000)).toBe("Add a brief.");
  });
  it("reports how many characters are missing and how many over", () => {
    expect(lengthError("title", "Hi", 8, 80)).toBe("The title needs at least 8 characters (2 now).");
    expect(lengthError("brief", "x".repeat(2_001), 40, 2_000)).toBe(
      "The brief can be at most 2000 characters (2001 now)."
    );
  });
  it("passes values inside the range, counting trimmed length", () => {
    expect(lengthError("title", "  Share our launch  ", 8, 80)).toBeUndefined();
  });
});

describe("parseWhole", () => {
  it("accepts separators and plain digits", () => {
    expect(parseWhole("1 000")).toBe(1_000);
    expect(parseWhole("1_000")).toBe(1_000);
    expect(parseWhole("0")).toBe(0);
  });
  it("refuses decimals, signs, exponents and unsafe integers", () => {
    expect(parseWhole("1.5")).toBeNull();
    expect(parseWhole("+5")).toBeNull();
    expect(parseWhole("1e3")).toBeNull();
    expect(parseWhole("99999999999999999999")).toBeNull();
  });
});

describe("parseAssetReward", () => {
  it("reads whole sats for sbtc", () => {
    expect(parseAssetReward("1,000", "sbtc")).toBe(1_000);
    expect(parseAssetReward("0", "sbtc")).toBe(0);
  });
  it("reads up to 6 decimals for stx and usdcx", () => {
    expect(parseAssetReward("0.000001", "stx")).toBe(1);
    expect(parseAssetReward("10.5", "usdcx")).toBe(10_500_000);
    expect(parseAssetReward("1.0000001", "usdcx")).toBeNull();
    expect(parseAssetReward("1.5", "sbtc")).toBeNull();
  });
});

describe("validateLink", () => {
  it("accepts empty and plain https links, including queries and hashes", () => {
    expect(validateLink("")).toBeUndefined();
    expect(validateLink("   ")).toBeUndefined();
    expect(validateLink("https://acme.example/launch?utm=swarm#top")).toBeUndefined();
  });
  it("refuses non-https, hostless and dotted hosts", () => {
    expect(validateLink("http://acme.example")).toMatch(/https/);
    expect(validateLink("acme.example")).toMatch(/https/);
    expect(validateLink("https://localhost/x")).toMatch(/https/);
    expect(validateLink("https://.acme.example/x")).toMatch(/https/);
    expect(validateLink("https://acme.example./x")).toMatch(/https/);
  });
  it("refuses whitespace and over-long links", () => {
    expect(validateLink("https://acme.example/a b")).toMatch(/https/);
    expect(validateLink("https://acme.example/" + "x".repeat(200))).toMatch(/at most 200/);
  });
});

describe("summaryFromBrief", () => {
  it("takes the first paragraph, trimmed", () => {
    expect(summaryFromBrief("  First paragraph.\n\nSecond paragraph.  ")).toBe("First paragraph.");
  });
  it("keeps single newlines inside the paragraph", () => {
    expect(summaryFromBrief("Line one\nLine two\n\nRest")).toBe("Line one\nLine two");
  });
  it("caps the summary at 200 characters", () => {
    expect(summaryFromBrief("a".repeat(300))).toHaveLength(200);
  });
});

describe("validateTask duration", () => {
  const draft: CampaignDraft = {
    templateId: "share",
    title: "Share our launch on X",
    sponsorName: "Acme",
    sponsorUrl: "",
    brief: "Write one original post on X about our launch, in your own words.",
    proofRule: "Link to a public post with #ad.",
    durationDays: 3,
    rewardSats: "1,000",
    maxResults: "200",
    paymentMethod: "sbtc",
  };
  it("accepts whole days inside the range", () => {
    expect(validateTask({ ...draft, durationDays: DURATION_MIN_DAYS })).toEqual({});
    expect(validateTask({ ...draft, durationDays: DURATION_MAX_DAYS })).toEqual({});
  });
  it("refuses fractions and out-of-range durations", () => {
    expect(validateTask({ ...draft, durationDays: 0 }).durationDays).toMatch(/whole number/);
    expect(validateTask({ ...draft, durationDays: 2.5 }).durationDays).toMatch(/whole number/);
    expect(validateTask({ ...draft, durationDays: DURATION_MAX_DAYS + 1 }).durationDays).toMatch(/whole number/);
  });
});
