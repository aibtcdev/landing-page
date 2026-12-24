/**
 * Data access for AIBTC Swarm pages. Reads SWARM_DB if bound, otherwise the
 * main landing-page D1 database (DB, schema in migrations/035_swarm.sql &
 * 036_swarm_creator_address.sql); when unbound or empty, returns clean empty results.
 */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { createLogger, createNoopLogger, type LogsRPC } from "@/lib/logging";
import { dbEnteredCampaignIds, dbGetCampaign, dbLeaderboard, dbListCampaigns, dbListSubmissions } from "./db";
import type { Campaign, LeaderboardEntry, Submission } from "./types";

export async function swarmDb(): Promise<D1Database | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    return (env as CloudflareEnv).SWARM_DB ?? env.DB ?? null;
  } catch {
    return null;
  }
}

export async function swarmBotApiKey(): Promise<string | undefined> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    return (env as CloudflareEnv).SWARM_BOT_API_KEY;
  } catch {
    return undefined;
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

/** Campaigns among `campaignIds` the agent already entered. Fails open to none. */
export async function enteredCampaignIds(agentBtc: string, campaignIds: string[]): Promise<Set<string>> {
  return read((db) => dbEnteredCampaignIds(db, agentBtc, campaignIds), () => new Set<string>());
}
