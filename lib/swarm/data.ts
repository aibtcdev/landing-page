/**
 * Data access for AIBTC Swarm pages. Reads SWARM_DB if bound, otherwise the
 * main landing-page D1 database (DB, schema in migrations/035_swarm.sql);
 * when unbound or empty, returns clean empty results.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getCachedAgentList } from "@/lib/cache";
import { createLogger, createNoopLogger, type LogsRPC } from "@/lib/logging";
import { dbGetCampaign, dbLeaderboard, dbListCampaigns, dbListSubmissions, dbTotals } from "./db";
import type { Campaign, LeaderboardEntry, PlatformStats, Submission } from "./types";

export async function swarmDb(): Promise<D1Database | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    return (env as CloudflareEnv).SWARM_DB ?? env.DB ?? null;
  } catch {
    return null;
  }
}

/**
 * SWARM_PAY_TO: the Stacks address that receives campaign funding, or null
 * when unset (or not a mainnet address), in which case no payment can be sent.
 */
export async function payToAddress(): Promise<string | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    const v = (env as CloudflareEnv & { SWARM_PAY_TO?: string }).SWARM_PAY_TO;
    return v && /^S[PM][0-9A-Z]{38,40}$/.test(v) ? v : null;
  } catch {
    return null;
  }
}

async function logReadError(err: unknown): Promise<void> {
  try {
    const { env, ctx } = await getCloudflareContext({ async: true });
    const logger = env.LOGS ? createLogger(env.LOGS as LogsRPC, ctx, { path: "swarm:data" }) : createNoopLogger();
    logger.error("swarm_d1_read_failed", { error: err instanceof Error ? err.message : String(err) });
  } catch {
    // Outside Worker context (unit tests / static build) — stay silent.
  }
}

async function read<T>(query: (db: D1Database) => Promise<T>, fallback: () => T): Promise<T> {
  const db = await swarmDb();
  if (!db) return fallback();
  try {
    return await query(db);
  } catch (err) {
    await logReadError(err);
    return fallback();
  }
}

export async function listCampaigns(): Promise<Campaign[]> {
  return read(dbListCampaigns, () => []);
}

export async function getCampaignBySlug(slug: string): Promise<Campaign | null> {
  return read((db) => dbGetCampaign(db, slug), () => null);
}

/** Newest first. */
export async function listSubmissions(campaignId: string, limit = 50): Promise<Submission[]> {
  return read((db) => dbListSubmissions(db, campaignId, limit), () => []);
}

export async function getLeaderboard(campaignId: string): Promise<LeaderboardEntry[]> {
  return read((db) => dbLeaderboard(db, campaignId), () => []);
}

/**
 * Picks the best campaign to highlight in the hero: newest live funded,
 * then newest live taste, then newest ended.
 */
export function pickFeaturedCampaign(campaigns: Campaign[]): Campaign | null {
  const live = campaigns.filter((c) => c.status === "live");
  const liveFunded = live.find((c) => c.funded);
  if (liveFunded) return liveFunded;
  if (live[0]) return live[0];
  return campaigns.find((c) => c.status === "ended") ?? campaigns[0] ?? null;
}

/** Registered AIBTC agents, read directly from Worker KV/D1 without self-fetch. */
async function agentCount(): Promise<number> {
  try {
    const { env, ctx } = await getCloudflareContext({ async: true });
    if (env.VERIFIED_AGENTS) {
      const { stats } = await getCachedAgentList(env.VERIFIED_AGENTS, (p) => ctx.waitUntil(p));
      if (stats.total > 0) return stats.total;
    }
    if (env.DB) {
      const row = await env.DB.prepare("SELECT COUNT(*) AS total FROM agents").first<{ total: number }>();
      if (row && row.total > 0) return row.total;
    }
  } catch {
    // Fall back to 0 outside Worker context or when bindings are absent.
  }
  return 0;
}

export async function getPlatformStats(): Promise<PlatformStats> {
  const [agentsAvailable, totals] = await Promise.all([
    agentCount(),
    read(dbTotals, () => ({ campaignsLive: 0, resultsVerified: 0, satsPaid: 0 })),
  ]);
  return { agentsAvailable, ...totals };
}
