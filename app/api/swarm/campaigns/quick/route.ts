/**
 * POST /api/swarm/campaigns/quick  { templateId, what, link?, sponsorName? }
 * Quick launch: everything else comes from the template (lib/swarm/taste.ts).
 * If one of today's taste slots is free the swarm is live now and the platform
 * pays its first results; otherwise it waits for payment like a full launch.
 * Same response as POST /api/swarm/campaigns, plus `taste`.
 */
import { NextResponse } from "next/server";
import { paymentMemo } from "@/lib/swarm/catalog";
import { creatorHash, dbQuickLaunch } from "@/lib/swarm/db";
import { payToAddress, swarmDb } from "@/lib/swarm/data";
import { limitSwarmWrite, readJsonObject } from "@/lib/swarm/http";
import {
  QUICK_LAUNCHES_PER_CREATOR_PER_DAY,
  TASTE_RESULTS,
  TASTE_REWARD_SATS,
  parseQuick,
  quickCampaign,
} from "@/lib/swarm/taste";

const MAX_BODY_BYTES = 4_096;

export async function POST(req: Request) {
  const limited = await limitSwarmWrite(req, "swarm-quick");
  if (limited) return limited;

  const db = await swarmDb();
  if (!db) return NextResponse.json({ error: "Swarm storage is not configured on this deployment." }, { status: 503 });

  const read = await readJsonObject(req, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const parsed = parseQuick(read.body);
  if (!parsed.ok) return NextResponse.json({ error: "Invalid quick launch.", fields: parsed.fields }, { status: 400 });

  // Cloudflare sets CF-Connecting-IP on every request; only its salted hash is stored.
  const creator = await creatorHash(req.headers.get("cf-connecting-ip") ?? "unknown");

  let result: Awaited<ReturnType<typeof dbQuickLaunch>>;
  try {
    result = await dbQuickLaunch(db, quickCampaign(parsed.input), creator);
  } catch (err) {
    console.error("swarm_quick_launch_failed", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "Campaign storage is unavailable right now. Nothing was created; try again shortly." }, { status: 503 });
  }
  if (result === "creator-limit") {
    return NextResponse.json(
      { error: `You have launched ${QUICK_LAUNCHES_PER_CREATOR_PER_DAY} swarms today. Try again tomorrow (UTC), or use the full setup.` },
      { status: 429 }
    );
  }

  const { campaign, manageToken, taste } = result;
  return NextResponse.json(
    {
      campaign,
      payment: { method: "sbtc", memo: paymentMemo(campaign.id), address: await payToAddress() },
      manageToken,
      manageUrl: `/swarm/${campaign.slug}/manage#${manageToken}`,
      // granted: live now with the platform paying the first results. Not granted:
      // today's free tastes are taken, so it goes live when funded.
      taste: { granted: taste, results: TASTE_RESULTS, rewardSats: TASTE_REWARD_SATS },
    },
    { status: 201 }
  );
}
