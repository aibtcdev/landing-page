/** Quick launch and manage PATCH routes against SQLite with the real migrations. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sqliteD1 } from "@/lib/swarm/__tests__/d1-sqlite";

const PAY_TO = "SP000000000000000000002Q6VF78";
let db: D1Database;
vi.mock("@/lib/swarm/data", () => ({ swarmDb: async () => db, payToAddress: async () => PAY_TO }));

const { POST: quickPost } = await import("../quick/route");
const { GET: manageGet, PATCH: managePatch } = await import("../[id]/manage/route");
const { dbFundCampaign } = await import("@/lib/swarm/db");

beforeEach(() => {
  ({ db } = sqliteD1());
});

function quick(body: unknown, ip = "203.0.113.7") {
  return quickPost(
    new Request("https://swarm.test/api/swarm/campaigns/quick", {
      method: "POST",
      headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip },
      body: JSON.stringify(body),
    })
  );
}

async function launch(ip = "203.0.113.7") {
  const res = await quick({ templateId: "share", what: "Share our wallet launch on X", link: "https://www.example.com/launch" }, ip);
  expect(res.status).toBe(201);
  return (await res.json()) as {
    campaign: { id: string; slug: string; status: string; funded: boolean; sponsor: { name: string; url?: string } };
    manageToken: string;
    manageUrl: string;
    payment: { method: string; memo: string; address: string };
    taste: { granted: boolean; results: number; rewardSats: number };
  };
}

const params = (id: string) => ({ params: Promise.resolve({ id }) });
function patch(id: string, token: string, body: unknown) {
  return managePatch(
    new Request(`https://swarm.test/api/swarm/campaigns/${id}/manage`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    }),
    params(id)
  );
}

describe("POST /api/swarm/campaigns/quick", () => {
  it("launches live with a taste and returns the create shape", async () => {
    const body = await launch();
    expect(body.campaign).toMatchObject({ status: "live", funded: false, sponsor: { name: "example.com", url: "https://www.example.com/launch" } });
    expect(body.payment).toEqual({ method: "sbtc", memo: `SWRM:${body.campaign.id}`, address: PAY_TO });
    expect(body.manageUrl).toBe(`/swarm/${body.campaign.slug}/manage#${body.manageToken}`);
    expect(body.taste).toEqual({ granted: true, results: 3, rewardSats: 500 });
  });

  it("says when today's tastes are taken", async () => {
    for (const ip of ["1.1.1.1", "2.2.2.2", "3.3.3.3"]) await launch(ip);
    const body = await launch("4.4.4.4");
    expect(body.taste.granted).toBe(false);
    expect(body.campaign.status).toBe("awaiting-payment");
  });

  it("limits each creator to three a day with a plain 429", async () => {
    for (let i = 0; i < 3; i++) await launch();
    const res = await quick({ templateId: "share", what: "Share our wallet launch on X" });
    expect(res.status).toBe(429);
    expect(((await res.json()) as { error: string }).error).toMatch(/3 swarms today/);
  });

  it("returns 400 with fields for bad input", async () => {
    const res = await quick({ templateId: "share", what: "hi", link: "ftp://x" });
    expect(res.status).toBe(400);
    expect(Object.keys(((await res.json()) as { fields: object }).fields).sort()).toEqual(["link", "what"]);
  });
});

describe("PATCH /api/swarm/campaigns/{id}/manage", () => {
  it("needs the manage token", async () => {
    const { campaign } = await launch();
    expect((await patch(campaign.id, `swm_${"a".repeat(32)}`, { title: "A better title" })).status).toBe(401);
  });

  it("edits text and budget while unfunded, and GET shows the new top-up amount", async () => {
    const { campaign, manageToken } = await launch();
    const res = await patch(campaign.id, manageToken, { title: "A better title", sponsorUrl: "", rewardSats: "2,000", maxResults: 10, durationDays: 14 });
    expect(res.status).toBe(200);
    const view = (await res.json()) as { campaign: { title: string; rewardSats: number; sponsor: { url?: string } }; durationDays: number; payment: { totalSats: number } };
    expect(view.campaign).toMatchObject({ title: "A better title", rewardSats: 2_000 });
    expect(view.campaign.sponsor.url).toBeUndefined();
    expect(view.durationDays).toBe(14);
    expect(view.payment.totalSats).toBe(20_000);

    const got = await manageGet(new Request("https://swarm.test", { headers: { Authorization: `Bearer ${manageToken}` } }), params(campaign.id));
    expect(((await got.json()) as { payment: { totalSats: number } }).payment.totalSats).toBe(20_000);
  });

  it("returns 400 with fields, reusing the wizard's validators", async () => {
    const { campaign, manageToken } = await launch();
    const res = await patch(campaign.id, manageToken, { title: "short", rewardSats: "1.5", durationDays: 0 });
    expect(res.status).toBe(400);
    expect(Object.keys(((await res.json()) as { fields: object }).fields).sort()).toEqual(["durationDays", "rewardSats", "title"]);
  });

  it("refuses budget, proofRule, and sponsorUrl edits once topped up while keeping title editable, and allows switching asset while unfunded", async () => {
    const { campaign, manageToken } = await launch();
    expect((await patch(campaign.id, manageToken, { paymentMethod: "stx", rewardSats: "2.5", maxResults: 4 })).status).toBe(200);
    await dbFundCampaign(db, { campaignId: campaign.id, txid: "0xtx", asset: "stx", amount: BigInt(11_000_000), sender: "SPX", durationDays: 7 });
    expect((await patch(campaign.id, manageToken, { maxResults: 5 })).status).toBe(409);
    expect((await patch(campaign.id, manageToken, { proofRule: "Link to a public post that mentions our wallet by name." })).status).toBe(409);
    expect((await patch(campaign.id, manageToken, { sponsorUrl: "https://evil.example" })).status).toBe(409);
    expect((await patch(campaign.id, manageToken, { title: "Updated campaign title" })).status).toBe(200);
  });

  it("needs at least one field", async () => {
    const { campaign, manageToken } = await launch();
    expect((await patch(campaign.id, manageToken, { color: "red" })).status).toBe(400);
  });
});
