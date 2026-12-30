import { describe, expect, it } from "vitest";
import { campaignOpen, checkProofUrl, gistOwner, normaliseProofUrl, parseSubmitBody, withinWindow, xPostHandle } from "../submit";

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
  };
  const now = new Date("2026-12-17T00:00:00Z");
  it("is open when live, before the end, with room", () => expect(campaignOpen(base, now)).toBeNull());
  it("refuses ended and full campaigns", () => {
    expect(campaignOpen({ ...base, status: "ended" }, now)).toMatch(/not live/);
    expect(campaignOpen(base, new Date("2027-01-01T00:00:00Z"))).toMatch(/ended/);
    expect(campaignOpen({ ...base, stats: { ...base.stats, verified: 1, pending: 1 } }, now)).toMatch(/all the results/);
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
  it("reads the owning GitHub account from a gist link only", () => {
    expect(gistOwner("https://gist.github.com/Some-User/0c2d59d67c26637472e6825cf6c4925b")).toBe("some-user");
    expect(gistOwner("https://gist.github.com/some-user/0c2d59d6/3f1a?file=a.md#x")).toBe("some-user");
    expect(gistOwner("https://gist.github.com/some-user/0c2d59d6/")).toBe("some-user");
    expect(gistOwner("https://gist.github.com/0c2d59d67c26637472e6825cf6c4925b")).toBeNull();
    expect(gistOwner("https://github.com/some-user/repo/pull/3")).toBeNull();
    expect(gistOwner("https://gist.github.com/some_user%25/abc")).toBeNull();
    expect(gistOwner("not a url")).toBeNull();
  });
  it("refuses every respelling of a gist link, on any template", () => {
    const respelled = [
      "https://a@gist.github.com/octocat/1111", // credentials
      "https://a:b@gist.github.com/octocat/1111",
      "https://gist.github.com:444/octocat/1111", // port
      "https://gist.github.com./octocat/1111", // trailing dot
      "https://gist.github.com/%6fctocat/1111", // percent-encoded account
      "https://gist.github.com//octocat/1111", // doubled slash
      "https://gist.github.com/1111aaaa", // no account
      "https://gist.github.com/octocat", // no gist id
      "https://gist.github.com/octocat/starred",
      "https://gist.githubusercontent.com/octocat/1111/raw/x.md", // raw file host
    ];
    for (const url of respelled) {
      expect(checkProofUrl("research", url, null), url).not.toBeNull();
      expect(checkProofUrl("find", url, null), url).not.toBeNull();
      expect(gistOwner(url), url).toBeNull();
    }
    // The plain form, and its default-port spelling (which URL folds away), still pass and carry the account.
    for (const url of ["https://gist.github.com/OctoCat/1111", "https://gist.github.com:443/octocat/1111aaaa/2222bbbb"]) {
      expect(checkProofUrl("research", url, null), url).toBeNull();
      expect(checkProofUrl("find", url, null), url).toBeNull();
      expect(gistOwner(url), url).toBe("octocat");
      expect(normaliseProofUrl(url).startsWith("https://gist.github.com/octocat/"), url).toBe(true);
    }
  });
  it("refuses credentials, ports and trailing-dot hosts on any link", () => {
    expect(checkProofUrl("find", "https://user@example.org/page", null)).not.toBeNull();
    expect(checkProofUrl("find", "https://example.org:8443/page", null)).not.toBeNull();
    expect(checkProofUrl("find", "https://example.org./page", null)).not.toBeNull();
    expect(checkProofUrl("find", "https://example.org/page?x=1#y", null)).toBeNull();
    expect(checkProofUrl("build", "https://x@github.com/o/r/pull/12", null)).not.toBeNull();
  });
  it("normalises so the same post cannot be filed twice", () => {
    expect(normaliseProofUrl("https://twitter.com/ExAmplebot/status/123456/?s=20#x")).toBe(normaliseProofUrl("https://x.com/examplebot/status/123456"));
  });
  it("keeps the same gist or pull request from being filed twice under a different case", () => {
    expect(normaliseProofUrl("https://gist.github.com/Alice/AbC123")).toBe(normaliseProofUrl("https://gist.github.com/alice/abc123/"));
    expect(normaliseProofUrl("https://www.github.com/Org/Repo/pull/7?diff=split#files")).toBe(normaliseProofUrl("https://github.com/org/repo/pull/7"));
  });
  it("does not merge different items on a case-sensitive link or that differ in the query", () => {
    // find campaigns accept any https link; the query or the case is often what names the item
    expect(normaliseProofUrl("https://www.youtube.com/watch?v=dQw4w9WgXcQ")).not.toBe(normaliseProofUrl("https://www.youtube.com/watch?v=jNQXAC9IVRw"));
    expect(normaliseProofUrl("https://example.com/item/AbC")).not.toBe(normaliseProofUrl("https://example.com/item/abc"));
  });
  it("still treats tracking parameters, parameter order and fragments as the same link", () => {
    expect(normaliseProofUrl("https://example.com/watch?v=1&utm_source=x&fbclid=zz#t=3")).toBe(normaliseProofUrl("https://www.example.com/watch?v=1"));
    expect(normaliseProofUrl("https://example.com/p?b=2&a=1")).toBe(normaliseProofUrl("https://example.com/p?a=1&b=2"));
  });
});
