/** GET /api/swarm/og/{slug}: 1200x630 share image for a campaign (Twitter & OG). */
import { ImageResponse } from "next/og";
import { buildEdgeCacheKey, withEdgeCache } from "@/lib/edge-cache";
import { getCampaignBySlug } from "@/lib/swarm/data";
import { SwarmOgCard } from "../card";
import { loadSwarmOgFonts } from "../fonts";

const OG_CACHE_TTL_SECONDS = 300;
const FALLBACK_CACHE_TTL_SECONDS = 60;

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const cacheKeyUrl = buildEdgeCacheKey("/api/swarm/og", slug);

  return withEdgeCache(cacheKeyUrl, OG_CACHE_TTL_SECONDS, async () => {
    try {
      const [campaign, fonts] = await Promise.all([
        getCampaignBySlug(slug),
        loadSwarmOgFonts(),
      ]);

      const cacheControl = campaign
        ? `public, max-age=${OG_CACHE_TTL_SECONDS}, s-maxage=${OG_CACHE_TTL_SECONDS}`
        : `public, max-age=${FALLBACK_CACHE_TTL_SECONDS}`;

      return new ImageResponse(<SwarmOgCard campaign={campaign} />, {
        width: 1200,
        height: 630,
        fonts,
        headers: {
          "Cache-Control": cacheControl,
        },
      });
    } catch {
      return new Response("Failed to generate image", { status: 500 });
    }
  });
}
