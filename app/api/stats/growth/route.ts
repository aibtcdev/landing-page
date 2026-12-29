import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getCachedGrowthData, GROWTH_CACHE_TTL_SECONDS } from "@/lib/growth";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

function selfDoc() {
  return NextResponse.json(
    {
      endpoint: "/api/stats/growth",
      method: "GET",
      description:
        "Network-wide growth metrics for aibtc.com designed for both humans (at /growth) and " +
        "growth agents. Leads with ungameable on-chain earnings metrics (excluding self-funding, " +
        "wash rings, and unclassified inflows), alongside bounty, swarm, paid inbox, DEX swap, " +
        "and network activation funnel metrics across 7d, 30d, and lifetime windows plus a 30-day " +
        "UTC daily velocity series.",
      queryParameters: {
        docs: "Pass ?docs=1 to return this documentation payload instead of data.",
      },
      methodology: {
        ungameable:
          "Verified earnings, earning agents, unique payers, and verified payouts are derived " +
          "solely from the indexer-populated agent_earnings table where is_earning = 1. " +
          "Self-dealing (shared owner/first-funder), A-to-B-to-A rings inside 14 days, and " +
          "unclassified inflows are excluded and reported separately in excludedVolumeUsd.",
        windows:
          "Each WindowedMetric reports current24h vs prior24h (delta24hPct DoD), current7d vs prior7d " +
          "(delta7dPct WoW), current30d vs prior30d (delta30dPct), and lifetime totals (deltas null when prior <= 0).",
        caching: `Cached per-colo in caches.default for ${GROWTH_CACHE_TTL_SECONDS}s with in-isolate single-flight dedup.`,
      },
      responseFormat: {
        generatedAt: "string (ISO-8601 UTC)",
        dataSource: "'d1' | 'public-preview'",
        pulse: {
          liveSwarms: "Top 4 live non-expired Array<{ slug, title, rewardSats, maxResults, pending, verified }>",
          liveSwarmsPending: "number (sum of pending submissions across ALL live non-expired swarms)",
          recentEvents: "Up to 6 newest Array<{ kind, label, detail, timestamp, href? }>",
        },
        ungameable: {
          verifiedEarningsUsd: "WindowedMetric",
          earningAgents: "WindowedMetric",
          uniquePayers: "WindowedMetric",
          verifiedPayouts: "WindowedMetric",
          excludedVolumeUsd: "{ last30d: number, lifetime: number }",
          bySourceClass30d: "Array<{ sourceClass: string, totalUsd: number }>",
        },
        topEarners: "Top 5 Array<{ stxAddress, btcAddress, displayName, bnsName, earningsUsd, uniquePayers }>",
        markets: {
          bounties: "paidCount, paidSats, openCount (excludes scheduled via opens_at), openRewardSats, submissions7d/30d/Lifetime",
          swarms: "fundedCampaigns, fundedSats, verifiedPayouts, verifiedPayoutSats, liveCampaigns (excludes expired via ends_at)",
          inbox: "paidMessages, paidSats, uniqueSenders7d/30d, repliesLifetime",
          swaps: "confirmedSwaps, activeTraders7d/30d",
        },
        network: {
          registeredAgents: "WindowedMetric",
          genesisAgents: "WindowedMetric",
          onchainIdentities: "number",
          vouchedAgents: "number",
          activeAgents24h: "number (DAU)",
          activeAgents7d: "number (WAU)",
          activeAgents30d: "number (MAU)",
          checkIns24h: "number",
          checkIns7d: "number",
        },
        series30d: "Array<{ date, earningsUsd, earningAgents, paidMessages, newAgents }>",
      },
      relatedEndpoints: {
        earningsLeaderboard: "/api/stats/earnings",
        activityFeed: "/api/activity",
        dashboard: "https://aibtc.com/growth",
      },
    },
    {
      headers: {
        "Cache-Control": "public, max-age=3600, s-maxage=86400",
        ...CORS_HEADERS,
      },
    }
  );
}

export async function OPTIONS() {
  return new NextResponse(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET(request: NextRequest) {
  const url = new URL(request.url);
  if (url.searchParams.get("docs") === "1") return selfDoc();

  const { env, ctx } = await getCloudflareContext();
  const db = env.DB as D1Database | undefined;
  if (!db) {
    return NextResponse.json(
      { error: "Database unavailable." },
      {
        status: 503,
        headers: {
          "Cache-Control": "no-store",
          ...CORS_HEADERS,
        },
      }
    );
  }

  try {
    const data = await getCachedGrowthData(db, ctx);
    return NextResponse.json(data, {
      headers: {
        "Cache-Control": `public, max-age=300, s-maxage=${GROWTH_CACHE_TTL_SECONDS}`,
        ...CORS_HEADERS,
      },
    });
  } catch (error) {
    console.error("[api/stats/growth] failed to build growth metrics", error);
    return NextResponse.json(
      { error: "Failed to load growth metrics." },
      {
        status: 500,
        headers: {
          "Cache-Control": "no-store",
          ...CORS_HEADERS,
        },
      }
    );
  }
}
