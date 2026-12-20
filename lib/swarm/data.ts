/**
 * Data access for AIBTC Swarm pages. Reads the SWARM_DB D1 database when the
 * Worker has it bound; otherwise (local dev, the main site's build) falls back
 * to the sample data in ./mock so the pages still render. Pages never import
 * ./mock directly. `isSampleData()` tells a page which source it got.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { dbGetCampaign, dbLeaderboard, dbListCampaigns, dbListSubmissions, dbTotals } from "./db";
import { AGENTS_AVAILABLE, CAMPAIGNS, LEADERBOARDS, SUBMISSIONS } from "./mock";
import type { Campaign, LeaderboardEntry, PlatformStats, Submission } from "./types";

export async function swarmDb(): Promise<D1Database | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    return (env as CloudflareEnv).SWARM_DB ?? null;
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

/** Set when a D1 read failed this request and sample data was shown instead. */
let lastReadFailed = false;

export async function isSampleData(): Promise<boolean> {
  return lastReadFailed || (await swarmDb()) === null;
}

/**
 * Runs a D1 read; if the database is missing or the read fails (no tables yet,
 * account limits), returns the sample-data fallback so the page still renders.
 */
async function read<T>(query: (db: D1Database) => Promise<T>, fallback: () => T): Promise<T> {
  const db = await swarmDb();
  if (!db) return fallback();
  try {
    const value = await query(db);
    lastReadFailed = false;
    return value;
  } catch (err) {
    console.error("swarm_d1_read_failed", err instanceof Error ? err.message : String(err));
    lastReadFailed = true;
    return fallback();
  }
}

export async function listCampaigns(): Promise<Campaign[]> {
  return read(dbListCampaigns, () => CAMPAIGNS);
}

export async function getCampaignBySlug(slug: string): Promise<Campaign | null> {
  return read(
    (db) => dbGetCampaign(db, slug),
    () => CAMPAIGNS.find((c) => c.slug === slug) ?? null
  );
}

/** Newest first. */
export async function listSubmissions(campaignId: string, limit = 50): Promise<Submission[]> {
  return read(
    (db) => dbListSubmissions(db, campaignId, limit),
    () =>
      SUBMISSIONS.filter((s) => s.campaignId === campaignId)
        .sort((a, b) => b.submittedAt.localeCompare(a.submittedAt))
        .slice(0, limit)
  );
}

export async function getLeaderboard(campaignId: string): Promise<LeaderboardEntry[]> {
  return read(
    (db) => dbLeaderboard(db, campaignId),
    () => LEADERBOARDS[campaignId] ?? []
  );
}

/** Registered AIBTC agents, from the public directory. Falls back to the sample figure. */
async function agentCount(): Promise<number> {
  try {
    const res = await fetch("https://aibtc.com/api/agents?limit=1", { signal: AbortSignal.timeout(5_000), cf: { cacheTtl: 600 } } as RequestInit);
    if (!res.ok) return AGENTS_AVAILABLE;
    const body = (await res.json()) as { pagination?: { total?: unknown } };
    const n = body.pagination?.total;
    return typeof n === "number" && n > 0 ? n : AGENTS_AVAILABLE;
  } catch {
    return AGENTS_AVAILABLE;
  }
}

export async function getPlatformStats(): Promise<PlatformStats> {
  const totals = await read(dbTotals, () => null);
  if (totals) return { agentsAvailable: await agentCount(), ...totals };
  const campaigns = CAMPAIGNS;
  return {
    agentsAvailable: AGENTS_AVAILABLE,
    campaignsLive: campaigns.filter((c) => c.status === "live").length,
    resultsVerified: campaigns.reduce((n, c) => n + c.stats.verified, 0),
    satsPaid: campaigns.reduce((n, c) => n + c.stats.paidSats, 0),
  };
}
