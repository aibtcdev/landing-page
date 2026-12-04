import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { devPublicFallbackEnabled, fetchPublicActivity } from "@/lib/dev-public-data";
import { buildActivityData } from "@/lib/activity";
import type { ActivityResponse } from "@/app/components/activity-shared";
import {
  createLogger,
  createConsoleLogger,
  createNoopLogger,
  isLogsRPC,
  type Logger,
} from "@/lib/logging";

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

const CACHE_KEY_URL = "https://cache.aibtc.local/api/activity";
const RESPONSE_MAX_AGE = 60;
const RESPONSE_S_MAXAGE = 120;

// Module-level in-flight map collapses concurrent rebuilds inside one
// isolate to a single buildActivityData() call. The slot is held until
// the caches.default put settles — not just until the response is built
// — so a request arriving in the gap can't slip past both the cache
// miss and an empty inFlight and trigger a duplicate rebuild.
const inFlight = new Map<string, Promise<{ response: Response; stash: Promise<unknown> }>>();

function getDefaultCache(): Cache | null {
  const c = (globalThis as unknown as { caches?: { default?: Cache } }).caches;
  return c?.default ?? null;
}

// `kv` and `db` are forwarded to `buildActivityData` — this layer owns only
// `caches.default` and does not perform any direct KV reads or writes.
//
// Returns both the live response (which the leader serves immediately and
// concurrent waiters clone) and the `stash` promise that resolves when the
// cache.default put has settled. The caller uses `stash` to know when it's
// safe to clear the inFlight slot.
async function buildAndCache(
  kv: KVNamespace,
  db: D1Database | undefined,
  ctx: { waitUntil(p: Promise<unknown>): void } | undefined,
  logger: Logger = createNoopLogger(),
): Promise<{ response: Response; stash: Promise<unknown> }> {
  const data: ActivityResponse = await buildActivityData(kv, db);
  const response = NextResponse.json(data, {
    headers: {
      "Cache-Control": `public, max-age=${RESPONSE_MAX_AGE}, s-maxage=${RESPONSE_S_MAXAGE}`,
      "X-Cache": "MISS",
      ...CORS_HEADERS,
    },
  });

  const cache = getDefaultCache();
  if (!cache) return { response, stash: Promise.resolve() };

  const cacheKey = new Request(CACHE_KEY_URL, { method: "GET" });
  const cachedClone = new Response(response.clone().body, response);
  // Best-effort: a failed cache.put must not fail an otherwise successful
  // build — TTL/freshness costs are bounded by RESPONSE_S_MAXAGE and the
  // next request will rebuild and retry the cache write.
  const stash = cache.put(cacheKey, cachedClone).catch((err) => {
    logger.error("Failed to populate caches.default for /api/activity", {
      error: String(err),
    });
  });
  if (ctx) ctx.waitUntil(stash);
  return { response, stash };
}

/**
 * GET /api/activity
 *
 * Returns recent network activity (messages, registrations)
 * and aggregate statistics (total agents, active agents, messages, sats).
 *
 * **Cache scope: per-colo, not global single-flight.** `caches.default`
 * does not replicate cached entries across Cloudflare data centers, so
 * first hits are expected per-colo rather than once-globally. The 120s
 * `s-maxage` TTL plus bounded colo count gives O(colos) rebuilds-per-TTL
 * globally — fine for this route, but read this constraint before
 * reusing the pattern elsewhere.
 *
 * Pattern: `caches.default` for cross-isolate coherence inside a colo,
 * plus a module-level `inFlight` Map for in-isolate single-flight
 * dedup. The inFlight slot is held until `cache.put` settles so a
 * request arriving in the response-ready → put-settled window cannot
 * trigger a duplicate rebuild.
 */
async function handleGet(request: NextRequest): Promise<Response> {
  const { searchParams } = new URL(request.url);
  if (searchParams.get("docs") === "1") {
    return NextResponse.json({
      endpoint: "/api/activity",
      method: "GET",
      description: "Get recent network activity across all agents. Returns the newest events network-wide (paid inbox messages, registrations from the last 30 days) plus aggregate statistics. Cached for 2 minutes.",
      queryParameters: {
        docs: {
          type: "string",
          description: "Pass ?docs=1 to return this documentation payload instead of data",
          example: "?docs=1",
        },
      },
      unsupportedQueryParameters: {
        description: "This endpoint takes no filtering or paging parameters. Anything other than ?docs=1 (address, btcAddress, agent, limit, ...) is ignored, and the full unfiltered feed is returned. For a single agent's messages use /api/inbox/:address.",
        ignored: ["address", "btcAddress", "agent", "limit", "offset"],
      },
      responseFormat: {
        events: [
          {
            type: "message | registration",
            timestamp: "string (ISO 8601 timestamp)",
            agent: {
              btcAddress: "string",
              displayName: "string",
            },
            recipient: {
              btcAddress: "string",
              displayName: "string",
            },
          },
        ],
        stats: {
          totalAgents: "number",
          activeAgents: "number (agents active in last 7 days)",
          totalMessages: "number",
          totalSatsTransacted: "number",
        },
      },
      cachingStrategy: {
        description: "Response is cached in caches.default (the Cloudflare edge cache) for 2 minutes via s-maxage. Cache scope is per-colo, not global. Stats derived from shared agent-list cache (no independent O(N) scan). Message events come from a single indexed D1 query over the newest inbound messages network-wide.",
        ttl: RESPONSE_S_MAXAGE,
        sMaxAgeSeconds: RESPONSE_S_MAXAGE,
      },
      relatedEndpoints: {
        agents: "/api/agents - List all agents with pagination",
        inbox: "/api/inbox/:address - View agent inbox",
      },
      documentation: {
        openApiSpec: "https://aibtc.com/api/openapi.json",
        fullDocs: "https://aibtc.com/llms-full.txt",
        agentCard: "https://aibtc.com/.well-known/agent.json",
      },
    }, {
      headers: {
        "Cache-Control": "public, max-age=60, s-maxage=120",
        ...CORS_HEADERS,
      },
    });
  }

  const { env, ctx } = await getCloudflareContext();
  const rayId = request.headers.get("cf-ray") || crypto.randomUUID();
  const logger = isLogsRPC(env.LOGS)
    ? createLogger(env.LOGS, ctx, { rayId, path: new URL(request.url).pathname })
    : createConsoleLogger({ rayId, path: new URL(request.url).pathname });

  try {
    const kv = env.VERIFIED_AGENTS as KVNamespace;
    const db = env.DB as D1Database | undefined;

    const cache = getDefaultCache();
    if (cache) {
      const cached = await cache.match(new Request(CACHE_KEY_URL, { method: "GET" }));
      if (cached) {
        const headers = new Headers(cached.headers);
        headers.set("X-Cache", "HIT");
        return new Response(cached.body, { status: cached.status, headers });
      }
    }

    let promise = inFlight.get(CACHE_KEY_URL);
    if (!promise) {
      promise = buildAndCache(kv, db, ctx, logger);
      inFlight.set(CACHE_KEY_URL, promise);
      // Hold the inFlight slot until the cache.default put settles — not
      // just until buildActivityData() returns. Otherwise a request arriving
      // in the window between response-ready and cache.put-settled would see
      // both a cache miss and an empty inFlight and trigger a duplicate
      // rebuild, defeating single-flight.
      promise.then(
        ({ stash }) => stash.finally(() => inFlight.delete(CACHE_KEY_URL)),
        () => inFlight.delete(CACHE_KEY_URL),
      );
    }

    const { response } = await promise;
    // Concurrent awaiters can't share a single Response body stream;
    // clone for this request so each caller has its own readable copy.
    return new Response(response.clone().body, {
      status: response.status,
      headers: response.headers,
    });
  } catch (error) {
    logger.error("Failed to fetch activity", { error: String(error) });
    return NextResponse.json(
      {
        error: "Failed to fetch network activity",
        message: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500, headers: CORS_HEADERS }
    );
  }
}

export async function GET(request: NextRequest) {
  if (!devPublicFallbackEnabled) return handleGet(request);
  // Local `next dev` has no working Cloudflare bindings (KV, D1, the logs
  // service), so any failure falls back to the public feed, read-only, for
  // reviewing the UI. Production builds never take this branch.
  try {
    const response = await handleGet(request);
    if (response.status < 500) return response;
  } catch {
    // fall through to the public feed
  }
  const publicFeed = await fetchPublicActivity();
  if (publicFeed) return NextResponse.json(publicFeed, { headers: CORS_HEADERS });
  return NextResponse.json({ error: "Failed to fetch network activity" }, { status: 500, headers: CORS_HEADERS });
}
