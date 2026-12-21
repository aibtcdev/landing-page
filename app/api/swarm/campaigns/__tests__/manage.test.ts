/** Manage GET and PATCH routes against SQLite with the real migrations. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sqliteD1 } from "@/lib/swarm/__tests__/d1-sqlite";

let db: D1Database;
vi.mock("@/lib/swarm/data", () => ({ swarmDb: async () => db }));

const { GET: manageGet, PATCH: managePatch } = await import("../[id]/manage/route");
const { dbCreateCampaign } = await import("@/lib/swarm/db");

beforeEach(() => {
  ({ db } = sqliteD1());
});

async function launch() {
  return dbCreateCampaign(db, {
    templateId: "share",
    title: "Share our wallet launch on X",
    sponsorName: "Acme",
    brief: "Write one original post on X about our launch, in your own words.",
    proofRule: "Link to a public post with #ad.",
    durationDays: 7,
    rewardSats: 1_000,
    maxResults: 10,
    paymentMethod: "sbtc",
    creatorAddress: "SP000000000000000000002Q6VF78",
  });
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

describe("GET / PATCH /api/swarm/campaigns/{id}/manage", () => {
  it("requires a valid manage token", async () => {
    const { campaign } = await launch();
    expect((await patch(campaign.id, `swm_${"a".repeat(32)}`, { title: "A better title" })).status).toBe(401);
  });

  it("edits title, sponsorName, and brief while live", async () => {
    const { campaign, manageToken } = await launch();
    const res = await patch(campaign.id, manageToken, {
      title: "A better title",
      sponsorName: "Acme Labs",
      brief: "Updated brief with enough characters to satisfy validation rules.",
    });
    expect(res.status).toBe(200);
    const view = (await res.json()) as { campaign: { title: string; sponsor: { name: string } } };
    expect(view.campaign).toMatchObject({ title: "A better title", sponsor: { name: "Acme Labs" } });

    const got = await manageGet(
      new Request("https://swarm.test", { headers: { Authorization: `Bearer ${manageToken}` } }),
      params(campaign.id)
    );
    expect(got.status).toBe(200);
  });

  it("returns 409 for locked fields (budget, proofRule, sponsorUrl)", async () => {
    const { campaign, manageToken } = await launch();
    expect((await patch(campaign.id, manageToken, { maxResults: 5 })).status).toBe(409);
    expect((await patch(campaign.id, manageToken, { proofRule: "New proof rule." })).status).toBe(409);
    expect((await patch(campaign.id, manageToken, { sponsorUrl: "https://evil.example" })).status).toBe(409);
  });

  it("returns 400 on invalid fields or empty edit", async () => {
    const { campaign, manageToken } = await launch();
    const bad = await patch(campaign.id, manageToken, { title: "short" });
    expect(bad.status).toBe(400);
    expect(Object.keys(((await bad.json()) as { fields: object }).fields)).toEqual(["title"]);
    expect((await patch(campaign.id, manageToken, { color: "red" })).status).toBe(400);
  });
});
