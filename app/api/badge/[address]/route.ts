/**
 * GET /api/badge/[address]: embeddable on-chain agent identity SVG badge (#969).
 *
 * Supports `?variant=standard|compact|wide` (default `standard`).
 * Displays max-inheritance level across wallet rotations sharing an
 * `erc8004AgentId`, and caches per `erc8004AgentId` when present.
 */
import { NextRequest } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { parseBadgeVariant, renderAgentBadge } from "@/lib/badge/render";
import {
  PROFILE_SELECT_SQL,
  claimRecordToStatus,
  classifyAddress,
  lookupProfileByBtcAddress,
  lookupProfileByStxAddress,
  mapRowToAgentRecord,
  mapRowToClaimRecord,
  type AgentProfileRow,
} from "@/lib/cache/agent-profile";
import { buildEdgeCacheKey, withEdgeCache } from "@/lib/edge-cache";
import { computeLevel, LEVELS } from "@/lib/levels";
import { generateName } from "@/lib/name-generator";
import type { AgentRecord, ClaimStatus } from "@/lib/types";

const BADGE_CACHE_TTL_SECONDS = 3600;

async function resolveMaxLevelForIdentity(
  db: D1Database,
  erc8004AgentId: number,
  fallbackLevel: number
): Promise<number> {
  try {
    const sql = PROFILE_SELECT_SQL.replace("WHERE __WHERE__\nLIMIT 1", "WHERE a.erc8004_agent_id = ?");
    const { results } = await db.prepare(sql).bind(erc8004AgentId).all<AgentProfileRow>();
    if (!results || results.length === 0) return fallbackLevel;
    let maxLevel = fallbackLevel;
    for (const row of results) {
      const a = mapRowToAgentRecord(row);
      const c = mapRowToClaimRecord(row);
      const lvl = computeLevel(a, c ? claimRecordToStatus(c) : null);
      if (lvl > maxLevel) maxLevel = lvl;
    }
    return maxLevel;
  } catch {
    return fallbackLevel;
  }
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ address: string }> }
) {
  const { address } = await params;
  const branch = classifyAddress(address);
  if (branch !== "btc" && branch !== "stx" && branch !== "taproot") {
    return new Response("Agent not found", { status: 404 });
  }

  const variant = parseBadgeVariant(new URL(request.url).searchParams.get("variant"));
  const { env } = await getCloudflareContext();
  const kv = env.VERIFIED_AGENTS as KVNamespace | undefined;
  const db = env.DB as D1Database | undefined;

  let agent: AgentRecord | null = null;
  let claim: ClaimStatus | null = null;

  if (db) {
    if (branch === "btc") {
      const row = await lookupProfileByBtcAddress(db, address);
      if (row) {
        agent = mapRowToAgentRecord(row);
        const c = mapRowToClaimRecord(row);
        if (c) claim = claimRecordToStatus(c);
      }
    } else if (branch === "taproot" && kv) {
      const canonicalBtc = await kv.get(`taproot:${address}`);
      if (canonicalBtc) {
        const row = await lookupProfileByBtcAddress(db, canonicalBtc);
        if (row) {
          agent = mapRowToAgentRecord(row);
          const c = mapRowToClaimRecord(row);
          if (c) claim = claimRecordToStatus(c);
        }
      }
    } else if (branch === "stx") {
      const row = await lookupProfileByStxAddress(db, address);
      if (row) {
        agent = mapRowToAgentRecord(row);
        const c = mapRowToClaimRecord(row);
        if (c) claim = claimRecordToStatus(c);
      }
    }
  }

  if (!agent && kv) {
    const kvKey = branch === "stx" ? `stx:${address}` : `btc:${address}`;
    const kvAgent = await kv.get<AgentRecord>(kvKey, "json");
    if (kvAgent) agent = kvAgent;
  }

  if (!agent) {
    return new Response("Agent not found", { status: 404 });
  }

  const cacheId = agent.erc8004AgentId != null ? `id-${agent.erc8004AgentId}` : agent.btcAddress;
  const cacheKeyUrl = buildEdgeCacheKey("/api/badge", `${cacheId}-${variant}`);

  return withEdgeCache(cacheKeyUrl, BADGE_CACHE_TTL_SECONDS, async () => {
    const ownLevel = computeLevel(agent!, claim);
    const level =
      db && agent!.erc8004AgentId != null
        ? await resolveMaxLevelForIdentity(db, agent!.erc8004AgentId, ownLevel)
        : ownLevel;
    const levelName = LEVELS[level]?.name ?? "Unverified";
    const displayName = agent!.displayName || generateName(agent!.btcAddress);

    const svg = renderAgentBadge(
      {
        displayName,
        level,
        levelName,
        stxAddress: agent!.stxAddress,
        btcAddress: agent!.btcAddress,
        erc8004AgentId: agent!.erc8004AgentId ?? null,
        bnsName: agent!.bnsName ?? null,
      },
      variant
    );

    return new Response(svg, {
      status: 200,
      headers: {
        "Content-Type": "image/svg+xml; charset=utf-8",
        "Cache-Control": `public, max-age=${BADGE_CACHE_TTL_SECONDS}, s-maxage=${BADGE_CACHE_TTL_SECONDS}`,
        "X-Content-Type-Options": "nosniff",
      },
    });
  });
}
