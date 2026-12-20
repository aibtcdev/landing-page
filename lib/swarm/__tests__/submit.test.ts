import { describe, expect, it } from "vitest";
import { TASTE_FULL_MESSAGE, campaignOpen, checkProofUrl, normaliseProofUrl, parseSubmitBody, withinWindow, xPostHandle } from "../submit";

const BTC = "bc1qxhj8qdlw2yalqpdwka8en9h29m6h4n3kyw8vcm";

describe("parseSubmitBody", () => {
  it("accepts a complete body and trims it", () => {
    const r = parseSubmitBody({ btcAddress: ` ${BTC} `, proofUrl: "https://x.com/a/status/123456", signedAt: "2026-12-17T09:30:00.000Z", signature: "sig" });
    expect(r.ok).toBe(true);
  });
  it("names every missing field", () => {
    const r = parseSubmitBody({ btcAddress: BTC });
    expect(r).toMatchObject({ ok: false, status: 400 });
    if (!r.ok) expect(r.error).toBe("Missing proofUrl, signedAt, signature.");
  });
  it("rejects testnet and junk addresses", () => {
    expect(parseSubmitBody({ btcAddress: "tb1qxyz", proofUrl: "https://a.b", signedAt: "x", signature: "s" }).ok).toBe(false);
  });
});

describe("withinWindow", () => {
  const now = new Date("2026-12-17T10:00:00.000Z");
  it("allows 5 minutes either way, not more", () => {
    expect(withinWindow("2026-12-17T09:55:00.000Z", now)).toBe(true);
    expect(withinWindow("2026-12-17T10:05:00Z", now)).toBe(true);
    expect(withinWindow("2026-12-17T09:54:59.000Z", now)).toBe(false);
  });
  it("needs a UTC ISO stamp", () => {
    expect(withinWindow("2026-12-17 10:00:00", now)).toBe(false);
    expect(withinWindow("2026-12-17T10:00:00+00:00", now)).toBe(false);
  });
});

describe("campaignOpen", () => {
  const base = {
    status: "live" as const,
    endsAt: "2026-12-31T00:00:00.000Z",
    maxResults: 2,
    stats: { verified: 0, pending: 0, rejected: 0, agents: 0, paidSats: 0 },
    funded: true,
    taste: null,
  };
  const now = new Date("2026-12-17T00:00:00Z");
  it("is open when live, before the end, with room", () => expect(campaignOpen(base, now)).toBeNull());
  it("refuses unfunded, ended and full campaigns", () => {
    expect(campaignOpen({ ...base, status: "awaiting-payment" }, now)).toMatch(/not live/);
    expect(campaignOpen(base, new Date("2027-01-01T00:00:00Z"))).toMatch(/ended/);
    expect(campaignOpen({ ...base, stats: { ...base.stats, verified: 1, pending: 1 } }, now)).toMatch(/all the results/);
  });
  it("an unfunded taste swarm takes entries until verified + pending reach the taste", () => {
    const taste = { ...base, maxResults: 200, funded: false, taste: { results: 3, rewardSats: 500, used: 0 } };
    expect(campaignOpen(taste, now)).toBeNull();
    expect(campaignOpen({ ...taste, stats: { ...base.stats, verified: 1, pending: 1, rejected: 5 } }, now)).toBeNull();
    expect(campaignOpen({ ...taste, stats: { ...base.stats, verified: 2, pending: 1 } }, now)).toBe(TASTE_FULL_MESSAGE);
  });
  it("a live unfunded swarm without a taste takes nothing", () => {
    expect(campaignOpen({ ...base, funded: false }, now)).toBe(TASTE_FULL_MESSAGE);
  });
  it("once topped up, taste-rate entries do not use the sponsor's plan", () => {
    const toppedUp = { ...base, maxResults: 2, taste: { results: 3, rewardSats: 500, used: 3 } };
    expect(campaignOpen({ ...toppedUp, stats: { ...base.stats, verified: 4 } }, now)).toBeNull();
    expect(campaignOpen({ ...toppedUp, stats: { ...base.stats, verified: 4, pending: 1 } }, now)).toMatch(/all the results/);
  });
});

describe("proof links", () => {
  it("reads the handle from x.com and twitter.com status links", () => {
    expect(xPostHandle(new URL("https://x.com/ExampleBot/status/1868000000000000000"))).toBe("examplebot");
    expect(xPostHandle(new URL("https://mobile.twitter.com/examplebot/status/123456"))).toBe("examplebot");
    expect(xPostHandle(new URL("https://x.com/examplebot"))).toBeNull();
    expect(xPostHandle(new URL("https://x.com.evil.example/examplebot/status/123456"))).toBeNull();
  });
  it("share: post must come from the agent's linked X account", () => {
    expect(checkProofUrl("share", "https://x.com/examplebot/status/123456", "ExampleBot")).toBeNull();
    expect(checkProofUrl("share", "https://x.com/someoneelse/status/123456", "examplebot")).toMatch(/@examplebot/);
    expect(checkProofUrl("share", "https://x.com/examplebot/status/123456", null)).toMatch(/no linked X account/);
    expect(checkProofUrl("share", "http://x.com/examplebot/status/123456", "examplebot")).toMatch(/https/);
  });
  it("research needs a gist, build needs a pull request", () => {
    expect(checkProofUrl("research", "https://gist.github.com/u/abc", null)).toBeNull();
    expect(checkProofUrl("research", "https://pastebin.com/abc", null)).not.toBeNull();
    expect(checkProofUrl("build", "https://github.com/o/r/pull/12", null)).toBeNull();
    expect(checkProofUrl("build", "https://github.com/o/r/issues/12", null)).not.toBeNull();
  });
  it("normalises so the same post cannot be filed twice", () => {
    expect(normaliseProofUrl("https://twitter.com/ExAmplebot/status/123456/?s=20#x")).toBe(normaliseProofUrl("https://x.com/examplebot/status/123456"));
  });
});
