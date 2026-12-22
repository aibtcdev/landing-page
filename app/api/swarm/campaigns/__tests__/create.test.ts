/** POST /api/swarm/campaigns route tests against SQLite with real migrations. */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sqliteD1 } from "@/lib/swarm/__tests__/d1-sqlite";

let db: D1Database;
let botKey: string | undefined = "test-bot-secret";

vi.mock("@/lib/swarm/data", () => ({
  listCampaigns: async () => [],
  swarmDb: async () => db,
  swarmBotApiKey: async () => botKey,
}));

const { POST } = await import("../route");
const { DuplicateSourcePostError, dbCreateCampaign } = await import("@/lib/swarm/db");

beforeEach(() => {
  ({ db } = sqliteD1());
  botKey = "test-bot-secret";
});

function post(body: unknown, headers: Record<string, string> = {}) {
  return POST(
    new NextRequest("https://swarm.test/api/swarm/campaigns", {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify(body),
    })
  );
}

const VALID_BOT_BODY = {
  templateId: "share",
  title: "Share our wallet launch on X",
  brief: "Write one original post on X about our wallet launch in your own words and include the link.",
  rewardSats: "1000",
  maxResults: "10",
  sourcePostUrl: "https://x.com/Alice_Dev/status/1890123456789012345",
};

describe("POST /api/swarm/campaigns (bot X-post launch)", () => {
  it("creates a live campaign without wallet signature and applies defaults", async () => {
    const res = await post(VALID_BOT_BODY, { Authorization: `Bearer ${botKey}` });
    expect(res.status).toBe(201);
    const data = (await res.json()) as {
      campaign: {
        slug: string;
        status: string;
        sponsor: { name: string };
        asset: string;
        sourcePost?: { postId: string; url: string; authorHandle: string };
        creatorAddress?: string;
      };
      url: string;
      manageToken: string;
      manageUrl: string;
      payment: { method: string; memo: string };
    };
    expect(data.campaign.status).toBe("live");
    expect(data.campaign.sponsor.name).toBe("@alice_dev");
    expect(data.campaign.asset).toBe("sbtc");
    expect(data.campaign.creatorAddress).toBe("@alice_dev");
    expect(data.campaign.sourcePost).toEqual({
      postId: "1890123456789012345",
      url: "https://x.com/alice_dev/status/1890123456789012345",
      authorHandle: "alice_dev",
    });
    expect(data.url).toBe(`/swarm/${data.campaign.slug}`);
    expect(data.manageToken).toMatch(/^swm_/);
    expect(data.manageUrl).toBe(`/swarm/${data.campaign.slug}/manage#${data.manageToken}`);
  });

  it("rejects an invalid Bearer key with 401", async () => {
    const res = await post(VALID_BOT_BODY, { Authorization: "Bearer wrong-secret" });
    expect(res.status).toBe(401);
  });

  it("returns 503 when SWARM_BOT_API_KEY is not configured", async () => {
    botKey = undefined;
    const res = await post(VALID_BOT_BODY, { Authorization: "Bearer anything" });
    expect(res.status).toBe(503);
  });

  it("rejects missing or invalid sourcePostUrl with 400", async () => {
    const res = await post({ ...VALID_BOT_BODY, sourcePostUrl: "https://example.com/not-x" }, { Authorization: `Bearer ${botKey}` });
    expect(res.status).toBe(400);
    const data = (await res.json()) as { fields: Record<string, string> };
    expect(data.fields.sourcePostUrl).toBeTruthy();
  });

  it("rejects a mismatched sourceAuthorHandle with 400", async () => {
    const res = await post(
      { ...VALID_BOT_BODY, sourceAuthorHandle: "@someone_else" },
      { Authorization: `Bearer ${botKey}` }
    );
    expect(res.status).toBe(400);
    const data = (await res.json()) as { fields: Record<string, string> };
    expect(data.fields.sourceAuthorHandle).toBeTruthy();
  });

  it("deduplicates by tweet ID across x.com/twitter.com URLs and returns 409", async () => {
    const first = await post(VALID_BOT_BODY, { Authorization: `Bearer ${botKey}` });
    expect(first.status).toBe(201);
    const created = (await first.json()) as { campaign: { id: string; slug: string } };

    const second = await post(
      {
        ...VALID_BOT_BODY,
        title: "A different title for the same post",
        sourcePostUrl: "https://twitter.com/alice_dev/status/1890123456789012345?s=20",
      },
      { Authorization: `Bearer ${botKey}` }
    );
    expect(second.status).toBe(409);
    const dup = (await second.json()) as {
      error: string;
      existingCampaign: { id: string; slug: string; url: string };
    };
    expect(dup.existingCampaign).toEqual({
      id: created.campaign.id,
      slug: created.campaign.slug,
      url: `/swarm/${created.campaign.slug}`,
    });
  });

  it("throws DuplicateSourcePostError when fallbackSlug retry hits duplicate source_post_id", async () => {
    const first = await post(VALID_BOT_BODY, { Authorization: `Bearer ${botKey}` });
    expect(first.status).toBe(201);

    await expect(
      dbCreateCampaign(db, {
        templateId: "share",
        title: VALID_BOT_BODY.title,
        sponsorName: "@alice_dev",
        brief: VALID_BOT_BODY.brief,
        proofRule: "Link to a public post with #ad and our site link.",
        durationDays: 3,
        rewardSats: 1_000,
        maxResults: 10,
        paymentMethod: "sbtc",
        sourcePost: {
          postId: "1890123456789012345",
          url: "https://x.com/alice_dev/status/1890123456789012345",
          authorHandle: "alice_dev",
        },
      })
    ).rejects.toBeInstanceOf(DuplicateSourcePostError);
  });

  it("still requires a Stacks wallet signature when no Bearer header is provided", async () => {
    const res = await post({
      templateId: "share",
      title: "Share our wallet launch on X",
      sponsorName: "Acme",
      brief: "Write one original post on X about our wallet launch in your own words and include the link.",
      proofRule: "Link to a public post with #ad and our site link.",
      durationDays: 3,
      rewardSats: "1000",
      maxResults: "10",
      paymentMethod: "sbtc",
    });
    expect(res.status).toBe(401);
  });
});
