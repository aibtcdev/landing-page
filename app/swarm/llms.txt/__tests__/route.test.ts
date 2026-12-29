import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/swarm/data", () => ({
  listCampaigns: vi.fn().mockResolvedValue([
    {
      id: "sw_demo1234",
      slug: "demo-find",
      title: "Demo Find Campaign",
      status: "live",
      rewardSats: 1_000,
      asset: "sbtc",
      maxResults: 10,
      endsAt: "2027-01-01T00:00:00.000Z",
      proofRule: "Public link with primary-source URLs.",
      stats: { verified: 1, pending: 2, rejected: 0 },
    },
    {
      id: "sw_closed99",
      slug: "closed-find",
      title: "Closed Campaign",
      status: "ended",
      rewardSats: 1_000,
      asset: "sbtc",
      maxResults: 5,
      endsAt: "2026-01-01T00:00:00.000Z",
      proofRule: "Public link.",
      stats: { verified: 5, pending: 0, rejected: 0 },
    },
  ]),
}));

import { GET } from "../route";

describe("GET /swarm/llms.txt", () => {
  it("warns find submissions to check signed-out source URLs and documents re-review before payout", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("text/plain; charset=utf-8");

    const text = await res.text();
    expect(text).toContain("Open the proof signed out and check that source URLs survive a plain-text/HTML fetch");
    expect(text).toContain("Before an entry is paid, the sponsor can re-review and change its status");
    expect(text).toContain("once paid, status is final");
    expect(text).toContain("## Live campaigns (1)");
    expect(text).toContain("Demo Find Campaign");
    expect(text).not.toContain("Closed Campaign");
  });
});
