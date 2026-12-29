import { getGrowthDashboardData } from "./reads";
import type { GrowthDashboardData } from "./types";

/**
 * 10-minute edge cache TTL. Growth metrics are network-wide aggregates that
 * change gradually; collapsing reads to at most once per 10 minutes per colo
 * keeps D1 rows-read bounded regardless of human or agent polling traffic.
 */
export const GROWTH_CACHE_TTL_SECONDS = 600;

const GROWTH_CACHE_URL = "https://cache.aibtc.local/api/stats/growth:v1";

function getDefaultCache(): Cache | null {
  const c = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
  return c?.default ?? null;
}

const inFlight = new Map<string, Promise<GrowthDashboardData>>();

export async function getCachedGrowthData(
  db: D1Database,
  ctx?: { waitUntil?: (p: Promise<unknown>) => void }
): Promise<GrowthDashboardData> {
  const cache = getDefaultCache();
  if (cache) {
    const cacheKey = new Request(GROWTH_CACHE_URL, { method: "GET" });
    const cached = await cache.match(cacheKey);
    if (cached) {
      try {
        return (await cached.json()) as GrowthDashboardData;
      } catch {
        // Malformed entry — rebuild and overwrite below.
      }
    }
  }

  const existing = inFlight.get(GROWTH_CACHE_URL);
  if (existing) return existing;

  const rebuild = (async () => {
    try {
      const data = await getGrowthDashboardData(db);
      if (cache) {
        const res = new Response(JSON.stringify(data), {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": `public, max-age=300, s-maxage=${GROWTH_CACHE_TTL_SECONDS}`,
          },
        });
        const put = cache.put(new Request(GROWTH_CACHE_URL, { method: "GET" }), res);
        if (ctx?.waitUntil) {
          ctx.waitUntil(put);
        } else {
          await put;
        }
      }
      return data;
    } finally {
      inFlight.delete(GROWTH_CACHE_URL);
    }
  })();

  inFlight.set(GROWTH_CACHE_URL, rebuild);
  return rebuild;
}
