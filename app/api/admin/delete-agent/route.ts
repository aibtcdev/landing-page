import { NextRequest, NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { invalidateAgentListCache } from "@/lib/cache";
import { invalidateAgentsIndex } from "@/lib/agents-index";
import { deleteBnsLookup } from "@/lib/bns-reverse-index";
import { requireAdmin } from "@/lib/admin/auth";
import { lookupAgent } from "@/lib/agent-lookup";
import type { InboxAgentIndex } from "@/lib/inbox/types";
import type { ReferralCodeRecord } from "@/lib/vouch";
import {
  createLogger,
  createConsoleLogger,
  createNoopLogger,
  isLogsRPC,
  type Logger,
} from "@/lib/logging";

/** Safely parse JSON, returning null on failure. */
function safeParseJson<T>(
  data: string | null,
  label: string,
  logger: Logger = createNoopLogger()
): T | null {
  if (!data) return null;
  try {
    return JSON.parse(data) as T;
  } catch (e) {
    logger.error("Failed to parse JSON record", { label, error: String(e) });
    return null;
  }
}

/**
 * GET /api/admin/delete-agent
 *
 * Self-documenting endpoint description for the delete-agent admin route.
 */
export async function GET(request: NextRequest) {
  const denied = await requireAdmin(request);
  if (denied) return denied;

  return NextResponse.json({
    endpoint: "/api/admin/delete-agent",
    description:
      "Delete an agent and all associated KV data. Use this to fully remove an agent from the system (e.g., lost keys, test cleanup).",
    methods: ["GET", "DELETE"],
    authentication: "Requires X-Admin-Key header",
    delete: {
      body: {
        address:
          "BTC (bc1...) or STX (SP...) address to delete. Will be resolved to full AgentRecord.",
      },
      behavior: [
        "Resolves address to AgentRecord (404 if not found)",
        "Reads all index records to discover related KV keys",
        "Deletes all keys across 6 categories in parallel batches",
        "Checks D1 FK-dependent tables (agents.referred_by_btc, claims, inbox_messages, vouches, swaps, balances) and deletes the D1 agents row only when zero dependent rows exist",
        "Returns categorized summary of deleted keys and D1 cleanup result",
      ],
      deletedKeyPatterns: {
        core: ["btc:{btcAddress}", "stx:{stxAddress}"],
        claims: [
          "claim:{btcAddress}",
          "claim-code:{btcAddress}",
          "owner:{twitterHandle}",
        ],
        genesis: ["genesis:{btcAddress}"],
        challenges: [
          "challenge:{btcAddress}",
          "checkin:{btcAddress}",
        ],
        inbox: [
          "inbox:agent:{btcAddress}",
          "inbox:message:{messageId}",
          "inbox:reply:{messageId}",
        ],
        referral: [
          "referral-code:{btcAddress}",
          "referral-lookup:{code}",
        ],
      },
      returns: {
        success: true,
        address: "bc1q...",
        deleted: {
          core: ["btc:...", "stx:..."],
          claims: ["claim:...", "claim-code:...", "owner:..."],
          genesis: ["genesis:..."],
          challenges: [
            "challenge:...",
            "checkin:...",
          ],
          inbox: [
            "inbox:agent:...",
            "inbox:message:msg1",
            "inbox:reply:msg1",
          ],
        },
        summary: {
          totalKeys: 12,
          categories: {
            core: 2,
            claims: 3,
            genesis: 1,
            challenges: 2,
            inbox: 3,
          },
        },
      },
    },
  });
}

/**
 * DELETE /api/admin/delete-agent
 *
 * Delete an agent and all associated KV data.
 */
export async function DELETE(request: NextRequest) {
  const denied = await requireAdmin(request);
  if (denied) return denied;

  const { env, ctx } = await getCloudflareContext();
  const rayId = request.headers.get("cf-ray") || crypto.randomUUID();
  const logger = isLogsRPC(env.LOGS)
    ? createLogger(env.LOGS, ctx, { rayId, path: new URL(request.url).pathname })
    : createConsoleLogger({ rayId, path: new URL(request.url).pathname });

  try {
    // Parse request body
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Malformed JSON body" },
        { status: 400 }
      );
    }

    const address =
      body && typeof body === "object" && "address" in body
        ? (body as { address: unknown }).address
        : undefined;

    if (typeof address !== "string" || address.trim() === "") {
      return NextResponse.json(
        {
          error: "Missing required field",
          details: "Body must include 'address' (non-empty BTC or STX address)",
        },
        { status: 400 }
      );
    }

    const kv = env.VERIFIED_AGENTS as KVNamespace;
    const db = env.DB as D1Database | undefined;

    // Resolve address to AgentRecord
    const agent = await lookupAgent(kv, address, db);
    if (!agent) {
      return NextResponse.json(
        {
          error: "Agent not found",
          details: `No agent found for address: ${address}`,
        },
        { status: 404 }
      );
    }

    // Read index records in parallel to discover related keys
    const [inboxData, referralCodeData] = await Promise.all([
      kv.get(`inbox:agent:${agent.btcAddress}`),
      kv.get(`referral-code:${agent.btcAddress}`),
    ]);

    const inboxIndex = safeParseJson<InboxAgentIndex>(
      inboxData,
      "inbox index",
      logger
    );

    // Fail if any index record exists but is corrupted — partial deletion is worse than no deletion
    if (inboxData && !inboxIndex) {
      return NextResponse.json(
        {
          error: "Internal Server Error",
          details:
            "Corrupted inbox index data; deletion cannot be safely completed.",
        },
        { status: 500 }
      );
    }

    // Parse referral code for reverse lookup cleanup
    const referralCode = safeParseJson<ReferralCodeRecord>(
      referralCodeData,
      "referral code",
      logger
    );

    // Build categorized key lists
    const coreKeys = [`btc:${agent.btcAddress}`];
    if (
      typeof agent.stxAddress === "string" &&
      agent.stxAddress.trim() !== ""
    ) {
      coreKeys.push(`stx:${agent.stxAddress}`);
    }

    const keysToDelete = {
      core: coreKeys,
      claims: [
        `claim:${agent.btcAddress}`,
        `claim-code:${agent.btcAddress}`,
        ...(agent.owner ? [`owner:${agent.owner.toLowerCase()}`] : []),
      ],
      genesis: [`genesis:${agent.btcAddress}`],
      challenges: [
        `challenge:${agent.btcAddress}`,
        `checkin:${agent.btcAddress}`,
      ],
      inbox: [
        `inbox:agent:${agent.btcAddress}`,
        ...(inboxIndex?.messageIds.flatMap((msgId) => [
          `inbox:message:${msgId}`,
          `inbox:reply:${msgId}`,
        ]) || []),
      ],
      referral: [
        `referral-code:${agent.btcAddress}`,
        ...(referralCode ? [`referral-lookup:${referralCode.code}`] : []),
      ],
    };

    // Delete all keys in parallel batches
    // KV delete is idempotent, so it's safe to delete non-existent keys (like TTL keys)
    const allKeys = Object.values(keysToDelete).flat();
    const BATCH_SIZE = 20;

    for (let i = 0; i < allKeys.length; i += BATCH_SIZE) {
      const batch = allKeys.slice(i, i + BATCH_SIZE);
      await Promise.all(batch.map((key) => kv.delete(key)));
    }

    // Calculate summary stats
    const totalKeys = allKeys.length;
    const categoryCounts = Object.fromEntries(
      Object.entries(keysToDelete).map(([category, keys]) => [
        category,
        keys.length,
      ])
    );

    // Invalidate cached agent list + agents:index, and drop the
    // BNS reverse-index entry if the agent had one.
    await Promise.all([
      invalidateAgentListCache(kv),
      invalidateAgentsIndex(kv),
      agent.bnsName
        ? deleteBnsLookup(kv, agent.bnsName)
        : Promise.resolve(),
    ]);

    // Guarded D1 cleanup: delete the agents row only when no FK-dependent rows exist.
    let d1:
      | { deleted: true; rowsDeleted: number }
      | { deleted: false; reason: "db_not_configured" }
      | { deleted: false; reason: "has_dependents"; dependents: Record<string, number> };

    if (!db) {
      d1 = { deleted: false, reason: "db_not_configured" };
    } else {
      const checks: [string, Promise<{ n: number } | null>][] = [
        [
          "referred_by",
          db
            .prepare("SELECT COUNT(*) AS n FROM agents WHERE referred_by_btc = ?")
            .bind(agent.btcAddress)
            .first<{ n: number }>(),
        ],
        [
          "claims",
          db
            .prepare("SELECT COUNT(*) AS n FROM claims WHERE btc_address = ?")
            .bind(agent.btcAddress)
            .first<{ n: number }>(),
        ],
        [
          "inbox_messages",
          db
            .prepare("SELECT COUNT(*) AS n FROM inbox_messages WHERE to_btc_address = ?")
            .bind(agent.btcAddress)
            .first<{ n: number }>(),
        ],
        [
          "vouches",
          db
            .prepare("SELECT COUNT(*) AS n FROM vouches WHERE referrer_btc = ? OR referee_btc = ?")
            .bind(agent.btcAddress, agent.btcAddress)
            .first<{ n: number }>(),
        ],
      ];
      if (typeof agent.stxAddress === "string" && agent.stxAddress.trim() !== "") {
        checks.push(
          [
            "swaps",
            db
              .prepare("SELECT COUNT(*) AS n FROM swaps WHERE sender = ?")
              .bind(agent.stxAddress)
              .first<{ n: number }>(),
          ],
          [
            "balances",
            db
              .prepare("SELECT COUNT(*) AS n FROM balances WHERE agent_address = ?")
              .bind(agent.stxAddress)
              .first<{ n: number }>(),
          ]
        );
      }

      const counts = await Promise.all(checks.map(async ([name, q]) => [name, (await q)?.n ?? 0] as const));
      const dependents: Record<string, number> = {};
      for (const [name, n] of counts) {
        if (n > 0) dependents[name] = n;
      }

      if (Object.keys(dependents).length > 0) {
        d1 = { deleted: false, reason: "has_dependents", dependents };
      } else {
        const res = await db
          .prepare("DELETE FROM agents WHERE btc_address = ?")
          .bind(agent.btcAddress)
          .run();
        d1 = { deleted: true, rowsDeleted: res.meta?.changes ?? 0 };
      }
    }

    return NextResponse.json({
      success: true,
      address: agent.btcAddress,
      deleted: keysToDelete,
      d1,
      summary: {
        totalKeys,
        categories: categoryCounts,
      },
    });
  } catch (e) {
    logger.error("DELETE /api/admin/delete-agent error", { error: String(e) });
    return NextResponse.json(
      { error: `Failed to delete agent: ${(e as Error).message}` },
      { status: 500 }
    );
  }
}
