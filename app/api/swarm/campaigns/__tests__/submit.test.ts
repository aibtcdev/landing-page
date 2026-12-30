/** POST /api/swarm/campaigns/{id}/submit reachability tests against SQLite. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sqliteD1 } from "@/lib/swarm/__tests__/d1-sqlite";

const BTC = "bc1qxhj8qdlw2yalqpdwka8en9h29m6h4n3kyw8vcm";
const STX = "SP000000000000000000002Q6VF78";

let db: D1Database;
vi.mock("@/lib/swarm/data", () => ({ swarmDb: async () => db }));
vi.mock("@/lib/swarm/http", () => ({ limitSwarmWrite: async () => null }));
vi.mock("@/lib/bitcoin-verify", () => ({
  verifyBitcoinSignature: (_sig: string, _msg: string, btcAddress: string) => ({
    valid: true,
    address: btcAddress,
  }),
}));
vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: {
      VERIFIED_AGENTS: {
        get: async (key: string) =>
          key === `btc:${BTC}`
            ? { btcAddress: BTC, stxAddress: STX, displayName: "Test Agent", owner: "testagent" }
            : null,
      },
    },
  }),
}));

const { POST: submitPost } = await import("../[id]/submit/route");
const { dbCreateCampaign, dbGetCampaign } = await import("@/lib/swarm/db");

beforeEach(() => {
  ({ db } = sqliteD1());
});

afterEach(() => {
  vi.restoreAllMocks();
});

async function launch(templateId: "research" | "find" | "build") {
  const { campaign } = await dbCreateCampaign(db, {
    templateId,
    title: `Test ${templateId} campaign title`,
    sponsorName: "Acme",
    brief: "Complete the task and submit a valid public link as proof.",
    proofRule: "Submit a reachable public link matching the template.",
    durationDays: 7,
    rewardSats: 1_000,
    maxResults: 5,
    paymentMethod: "sbtc",
    creatorAddress: STX,
  });
  return campaign;
}

function submit(campaignId: string, proofUrl: string) {
  return submitPost(
    new Request(`https://swarm.test/api/swarm/campaigns/${campaignId}/submit`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        btcAddress: BTC,
        proofUrl,
        signedAt: new Date().toISOString(),
        signature: "sig",
      }),
    }),
    { params: Promise.resolve({ id: campaignId }) }
  );
}

describe("POST /api/swarm/campaigns/{id}/submit GitHub reachability", () => {
  it("accepts a research gist when HEAD returns 200", async () => {
    const campaign = await launch("research");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));

    const url = "https://gist.github.com/octocat/6cad326836d38bd3a7ae";
    const res = await submit(campaign.id, url);

    expect(res.status).toBe(201);
    expect(fetchSpy).toHaveBeenCalledWith(url, expect.objectContaining({ method: "HEAD", redirect: "follow" }));
    const updated = await dbGetCampaign(db, campaign.id);
    expect(updated?.stats.pending).toBe(1);
  });

  it("refuses a research gist when HEAD returns 404 without taking a slot", async () => {
    const campaign = await launch("research");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));

    const res = await submit(campaign.id, "https://gist.github.com/agent-6257/0123456789abcdef");

    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("GitHub says this gist does not exist or is not public.");
    const updated = await dbGetCampaign(db, campaign.id);
    expect(updated?.stats.pending).toBe(0);
  });

  it("fails open to pending when GitHub is unreachable or returns 503", async () => {
    const campaign = await launch("research");
    vi.spyOn(globalThis, "fetch").mockRejectedValueOnce(new Error("timeout"));

    const res1 = await submit(campaign.id, "https://gist.github.com/octocat/6cad326836d38bd3a7ae");
    expect(res1.status).toBe(201);

    const campaign2 = await launch("research");
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(new Response(null, { status: 503 }));

    const res2 = await submit(campaign2.id, "https://gist.github.com/octocat/6cad326836d38bd3a7ae");
    expect(res2.status).toBe(201);
  });

  it("refuses a find submission with a 404 gist link", async () => {
    const campaign = await launch("find");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));

    const res = await submit(campaign.id, "https://gist.github.com/agent-6257/deadbeef");

    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("GitHub says this gist does not exist or is not public.");
  });

  it("skips HEAD check for non-gist find URLs", async () => {
    const campaign = await launch("find");
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 200 }));

    const url = "https://example.com/report";
    const res = await submit(campaign.id, url);

    expect(res.status).toBe(201);
    expect(fetchSpy).not.toHaveBeenCalledWith(url, expect.anything());
  });

  it("refuses a build submission when the GitHub PR returns 404", async () => {
    const campaign = await launch("build");
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 404 }));

    const res = await submit(campaign.id, "https://github.com/aibtcdev/landing-page/pull/999999");

    expect(res.status).toBe(422);
    const body = (await res.json()) as { error: string };
    expect(body.error).toBe("GitHub says this pull request does not exist or is not public.");
  });
});
