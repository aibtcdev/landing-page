import { describe, expect, it } from "vitest";
import { getTemplate } from "../catalog";
import {
  ANONYMOUS_SPONSOR,
  QUICK_DURATION_DAYS,
  TASTE_RESULTS,
  TASTE_REWARD_SATS,
  TASTE_SLOTS_PER_DAY,
  needsFunding,
  parseQuick,
  quickBrief,
  quickCampaign,
  quickTitle,
  sponsorFromLink,
  tasteLeft,
  utcDayStart,
} from "../taste";
import { LIMITS, summaryFromBrief, validateBudget, validateTask } from "../validate";

describe("operator constants", () => {
  it("are 3 results x 500 sats, 3 tastes a day, 7-day quick swarms", () => {
    expect([TASTE_RESULTS, TASTE_REWARD_SATS, TASTE_SLOTS_PER_DAY, QUICK_DURATION_DAYS]).toEqual([3, 500, 3, 7]);
  });
});

describe("parseQuick", () => {
  it("accepts a template and one line, collapsing whitespace", () => {
    const r = parseQuick({ templateId: "share", what: "  Post about  our\nwallet launch  " });
    expect(r).toEqual({ ok: true, input: { templateId: "share", what: "Post about our wallet launch", link: "", sponsorName: "" } });
  });
  it("names every bad field", () => {
    const r = parseQuick({ templateId: "nope", what: "short", link: "http://x.com", sponsorName: "A" });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(Object.keys(r.fields).sort()).toEqual(["link", "sponsorName", "templateId", "what"]);
  });
  it("caps the line at 200 characters", () => {
    expect(parseQuick({ templateId: "find", what: "x".repeat(201) }).ok).toBe(false);
    expect(parseQuick({ templateId: "find", what: "x".repeat(200) }).ok).toBe(true);
  });
  it("ignores non-string values", () => {
    const r = parseQuick({ templateId: "share", what: 12345678 });
    expect(r.ok).toBe(false);
  });
});

describe("quick defaults", () => {
  it("keeps short lines as the title and cuts long ones at a word", () => {
    expect(quickTitle("Share our launch")).toBe("Share our launch");
    const long = quickTitle("Write a thread about why agents should hold sBTC and link to our docs page, with a clear example of a payout");
    expect(long.length).toBeLessThanOrEqual(LIMITS.title.max);
    expect(long.endsWith("…")).toBe(true);
    expect(long).not.toMatch(/\s…$/);
  });
  it("names the sponsor after the link host, else anonymous", () => {
    expect(sponsorFromLink("https://www.example.com/launch")).toBe("example.com");
    expect(sponsorFromLink("")).toBe(ANONYMOUS_SPONSOR);
  });
  it("leads the brief with the sponsor's line and link, then the template guidance", () => {
    const t = getTemplate("research");
    const brief = quickBrief(t, "Which wallets support sBTC?", "https://example.com");
    expect(brief.startsWith("Which wallets support sBTC?\n\nLink: https://example.com\n\n")).toBe(true);
    expect(brief).toContain("Answer the question above");
    expect(summaryFromBrief(brief)).toBe("Which wallets support sBTC?");
    expect(quickBrief(t, "Which wallets support sBTC?", "")).not.toContain("Link:");
  });
  it("fills a campaign that passes the full-wizard validators, for every template", () => {
    for (const templateId of ["share", "research", "find", "build"] as const) {
      const t = getTemplate(templateId);
      const c = quickCampaign({ templateId, what: "Do the thing we need done well", link: "https://example.com", sponsorName: "" });
      expect(c).toMatchObject({
        sponsorName: "example.com",
        sponsorUrl: "https://example.com",
        proofRule: t.defaultProofRule,
        durationDays: 7,
        rewardSats: t.typicalRewardSats,
        maxResults: t.defaultMaxResults,
        paymentMethod: "sbtc",
      });
      const draft = { ...c, sponsorUrl: c.sponsorUrl ?? "", rewardSats: String(c.rewardSats), maxResults: String(c.maxResults) };
      expect({ ...validateTask(draft), ...validateBudget(draft) }).toEqual({});
    }
  });
  it("uses the given sponsor name over the link host", () => {
    expect(quickCampaign({ templateId: "share", what: "Share our launch post", link: "https://example.com", sponsorName: "Acme" }).sponsorName).toBe("Acme");
  });
});

describe("taste state", () => {
  it("day starts at UTC midnight", () => {
    expect(utcDayStart(new Date("2026-12-18T23:59:59.999Z"))).toBe("2026-12-18T00:00:00.000Z");
  });
  it("needs funding while awaiting payment or running on the taste", () => {
    expect(needsFunding({ status: "awaiting-payment", funded: false })).toBe(true);
    expect(needsFunding({ status: "live", funded: false })).toBe(true);
    expect(needsFunding({ status: "live", funded: true })).toBe(false);
    expect(needsFunding({ status: "ended", funded: false })).toBe(false);
  });
  it("counts taste places left only while unfunded", () => {
    const taste = { results: 3, rewardSats: 500, used: 2 };
    expect(tasteLeft({ funded: false, taste })).toBe(1);
    expect(tasteLeft({ funded: false, taste: { ...taste, used: 5 } })).toBe(0);
    expect(tasteLeft({ funded: true, taste })).toBeNull();
    expect(tasteLeft({ funded: false, taste: null })).toBeNull();
  });
});
