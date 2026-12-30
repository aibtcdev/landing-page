import { beforeEach, describe, expect, it, vi, type Mock } from "vitest";
import type { Campaign } from "@/lib/swarm/types";

const imageResponseSpy = vi.fn();

vi.mock("next/og", () => ({
  ImageResponse: class extends Response {
    constructor(
      jsx: unknown,
      options?: { width?: number; height?: number; fonts?: unknown[]; headers?: Record<string, string> }
    ) {
      imageResponseSpy(jsx, options);
      super(new Uint8Array(), {
        status: 200,
        headers: {
          "content-type": "image/png",
          ...(options?.headers ?? {}),
        },
      });
    }
  },
}));

vi.mock("@/lib/swarm/data", () => ({
  getCampaignBySlug: vi.fn(),
}));

vi.mock("@/app/api/swarm/og/fonts", () => ({
  loadSwarmOgFonts: vi.fn(async () => []),
}));

import { getCampaignBySlug } from "@/lib/swarm/data";
import { truncateText } from "@/app/api/swarm/og/card";
import { GET } from "@/app/api/swarm/og/[slug]/route";
import { GET as publicOgGet } from "@/app/swarm/[slug]/og.png/route";

function makeCampaign(overrides: Partial<Campaign> = {}): Campaign {
  return {
    id: "cmp_1",
    slug: "launch-post",
    templateId: "share",
    title: "Share our Bitcoin L2 launch on X",
    sponsor: { name: "AIBTC Labs", url: "https://aibtc.com" },
    status: "live",
    summary: "Write one original post on X about our launch with a link to the site.",
    brief: "Write one original post.",
    proofRule: "Link to a public post.",
    rules: ["Include #ad"],
    rewardSats: 1_000,
    maxResults: 200,
    asset: "sbtc",
    startsAt: "2026-12-20T00:00:00.000Z",
    endsAt: "2026-12-27T00:00:00.000Z",
    stats: {
      verified: 48,
      pending: 10,
      rejected: 2,
      agents: 58,
      paidSats: 48_000,
    },
    ...overrides,
  };
}

describe("GET /api/swarm/og/[slug]", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders a 1200x630 PNG with 300s cache for a live sBTC campaign", async () => {
    (getCampaignBySlug as Mock).mockResolvedValue(makeCampaign());

    const res = await GET(new Request("https://aibtc.com/api/swarm/og/launch-post"), {
      params: Promise.resolve({ slug: "launch-post" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=300");
    expect(imageResponseSpy).toHaveBeenCalledTimes(1);
    const [, options] = imageResponseSpy.mock.calls[0];
    expect(options.width).toBe(1200);
    expect(options.height).toBe(630);
  });

  it("renders STX campaign with sourcePost", async () => {
    (getCampaignBySlug as Mock).mockResolvedValue(
      makeCampaign({
        slug: "stx-research",
        asset: "stx",
        rewardSats: 5_000_000,
        maxResults: 25,
        sourcePost: {
          postId: "1234567890",
          url: "https://x.com/aibtcdev/status/1234567890",
          authorHandle: "aibtcdev",
        },
      })
    );

    const res = await GET(new Request("https://aibtc.com/api/swarm/og/stx-research"), {
      params: Promise.resolve({ slug: "stx-research" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=300");
  });

  it("renders ended USDCx campaign", async () => {
    (getCampaignBySlug as Mock).mockResolvedValue(
      makeCampaign({
        slug: "usdcx-ended",
        status: "ended",
        asset: "usdcx",
        rewardSats: 10_000_000,
        maxResults: 50,
        stats: { verified: 50, pending: 0, rejected: 3, agents: 42, paidSats: 500_000_000 },
      })
    );

    const res = await GET(new Request("https://aibtc.com/api/swarm/og/usdcx-ended"), {
      params: Promise.resolve({ slug: "usdcx-ended" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
  });

  it("renders fallback card with 60s cache when campaign is not found", async () => {
    (getCampaignBySlug as Mock).mockResolvedValue(null);

    const res = await GET(new Request("https://aibtc.com/api/swarm/og/missing"), {
      params: Promise.resolve({ slug: "missing" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe("public, max-age=60");
  });

  it("returns 500 when campaign lookup throws", async () => {
    (getCampaignBySlug as Mock).mockRejectedValue(new Error("D1 unavailable"));

    const res = await GET(new Request("https://aibtc.com/api/swarm/og/broken"), {
      params: Promise.resolve({ slug: "broken" }),
    });

    expect(res.status).toBe(500);
  });

  it("re-exports the same GET handler at /swarm/[slug]/og.png", async () => {
    expect(publicOgGet).toBe(GET);
    (getCampaignBySlug as Mock).mockResolvedValue(makeCampaign());

    const res = await publicOgGet(new Request("https://aibtc.com/swarm/launch-post/og.png"), {
      params: Promise.resolve({ slug: "launch-post" }),
    });

    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
  });
});

describe("truncateText", () => {
  it("keeps short text unchanged and normalizes whitespace", () => {
    expect(truncateText("  Hello   Swarm  ", 20)).toBe("Hello Swarm");
  });

  it("keeps text at exact boundary unchanged", () => {
    expect(truncateText("1234567890", 10)).toBe("1234567890");
  });

  it("truncates long text on word boundary with ellipsis", () => {
    const out = truncateText("Build a fast and reliable Bitcoin agent indexing service", 30);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(30);
  });
});
