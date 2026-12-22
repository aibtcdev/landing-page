/**
 * AIBTC Swarm campaigns.
 *   GET  /api/swarm/campaigns  -> live and ended campaigns, taste swarms included (drafts and unpaid campaigns stay private)
 *   POST /api/swarm/campaigns  -> create an unpaid campaign; returns payment instructions and a one-time manage token
 *   (quick launch with defaults and a free taste: POST /api/swarm/campaigns/quick)
 */
import { NextRequest, NextResponse } from "next/server";
import { verifyBotBearer } from "@/lib/swarm/auth";
import { isSwarmAsset, isTemplateId, PAYMENT_METHODS, paymentMemo, TEMPLATES } from "@/lib/swarm/catalog";
import { dbCreateCampaign, dbFindCampaignBySourcePostId, DuplicateSourcePostError } from "@/lib/swarm/db";
import { listCampaigns, swarmBotApiKey, swarmDb } from "@/lib/swarm/data";
import { limitSwarmWrite, readJsonObject, str } from "@/lib/swarm/http";
import type { SourcePost } from "@/lib/swarm/types";
import {
  parseAssetReward,
  parseWhole,
  validateBudget,
  validatePayment,
  validateTask,
  type CampaignDraft,
} from "@/lib/swarm/validate";
import { verifySwarmLaunchSignature } from "@/lib/swarm/wallet-auth";
import { normalizeXHandle, parseXPostUrl } from "@/lib/swarm/xpost";

const MAX_BODY_BYTES = 16_384;

export async function GET() {
  const campaigns = await listCampaigns();
  return NextResponse.json({ campaigns }, { headers: { "Cache-Control": "public, max-age=30" } });
}

export async function POST(req: NextRequest) {
  const limited = await limitSwarmWrite(req, "swarm-create");
  if (limited) return limited;

  const db = await swarmDb();
  if (!db) return NextResponse.json({ error: "Swarm storage is not configured on this deployment." }, { status: 503 });

  const read = await readJsonObject(req, MAX_BODY_BYTES);
  if (!read.ok) return read.response;
  const body = read.body;

  const botAuth = await verifyBotBearer(req, await swarmBotApiKey());
  if (botAuth.provided && !botAuth.ok) {
    return NextResponse.json({ error: botAuth.error }, { status: botAuth.status });
  }
  const isBot = botAuth.provided && botAuth.ok;

  const rawTemplateId = str(body.templateId);
  const templateId = rawTemplateId || "find";
  const template = TEMPLATES.find((t) => t.id === templateId);

  const botErrors: Record<string, string> = {};
  let parsedSourcePost: SourcePost | undefined;
  if (isBot) {
    const parsed = parseXPostUrl(str(body.sourcePostUrl));
    if (!parsed) {
      botErrors.sourcePostUrl = "Provide a valid X post link: https://x.com/{handle}/status/{id}.";
    } else {
      parsedSourcePost = {
        postId: parsed.postId,
        url: parsed.canonicalUrl,
        authorHandle: parsed.handle,
      };
    }

    const rawHandle = str(body.sourceAuthorHandle).trim();
    if (rawHandle) {
      const normalized = normalizeXHandle(rawHandle);
      if (!normalized || (parsed && normalized !== parsed.handle)) {
        botErrors.sourceAuthorHandle = "Author handle must match the X post URL.";
      }
    }
  }

  const rawDuration = body.durationDays;
  const durationDays =
    isBot && (rawDuration === undefined || rawDuration === "")
      ? template?.defaultDurationDays ?? 3
      : typeof rawDuration === "number"
        ? rawDuration
        : Number(str(rawDuration));

  const draft: CampaignDraft = {
    templateId,
    title: str(body.title),
    sponsorName: isBot
      ? str(body.sponsorName).trim() || (parsedSourcePost ? `@${parsedSourcePost.authorHandle}` : "")
      : str(body.sponsorName),
    sponsorUrl: str(body.sponsorUrl),
    brief: str(body.brief),
    proofRule: isBot
      ? str(body.proofRule).trim() || template?.defaultProofRule || ""
      : str(body.proofRule),
    durationDays,
    rewardSats: str(body.rewardSats),
    maxResults: str(body.maxResults),
    paymentMethod: isBot ? str(body.paymentMethod).trim() || "sbtc" : str(body.paymentMethod),
  };
  const available = PAYMENT_METHODS.filter((m) => m.availability === "available").map((m) => m.id);
  const errors = {
    ...(rawTemplateId && !isTemplateId(rawTemplateId) ? { templateId: "Unknown template." } : {}),
    ...botErrors,
    ...validateTask(draft),
    ...validateBudget(draft),
    ...validatePayment(draft, available),
  };
  if (Object.keys(errors).length > 0) return NextResponse.json({ error: "Invalid campaign.", fields: errors }, { status: 400 });

  let creatorAddress: string | undefined;
  if (isBot) {
    const existing = await dbFindCampaignBySourcePostId(db, parsedSourcePost!.postId);
    if (existing) {
      return NextResponse.json(
        {
          error: "A swarm has already been launched from this X post.",
          existingCampaign: { id: existing.id, slug: existing.slug, url: `/swarm/${existing.slug}` },
        },
        { status: 409 }
      );
    }
    creatorAddress = `@${parsedSourcePost!.authorHandle}`;
  } else {
    const auth = verifySwarmLaunchSignature({
      creatorAddress: str(body.creatorAddress),
      creatorSignature: str(body.creatorSignature),
      signedAt: str(body.signedAt),
      title: draft.title,
    });
    if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: 401 });
    creatorAddress = auth.address;
  }

  const sponsorUrl = draft.sponsorUrl.trim();
  const asset = isSwarmAsset(draft.paymentMethod) ? draft.paymentMethod : "sbtc";

  let created: Awaited<ReturnType<typeof dbCreateCampaign>>;
  try {
    created = await dbCreateCampaign(db, {
      templateId: draft.templateId as Parameters<typeof dbCreateCampaign>[1]["templateId"],
      title: draft.title,
      sponsorName: draft.sponsorName,
      ...(sponsorUrl ? { sponsorUrl } : {}),
      brief: draft.brief,
      proofRule: draft.proofRule,
      durationDays: draft.durationDays,
      rewardSats: parseAssetReward(draft.rewardSats, asset)!,
      maxResults: parseWhole(draft.maxResults)!,
      paymentMethod: asset,
      ...(creatorAddress ? { creatorAddress } : {}),
      ...(parsedSourcePost ? { sourcePost: parsedSourcePost } : {}),
    });
  } catch (err) {
    if (err instanceof DuplicateSourcePostError) {
      const existing = await dbFindCampaignBySourcePostId(db, err.postId);
      return NextResponse.json(
        {
          error: "A swarm has already been launched from this X post.",
          ...(existing
            ? { existingCampaign: { id: existing.id, slug: existing.slug, url: `/swarm/${existing.slug}` } }
            : {}),
        },
        { status: 409 }
      );
    }
    console.error("swarm_create_failed", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "Campaign storage is unavailable right now. Nothing was created or charged; try again shortly." }, { status: 503 });
  }
  const { campaign, manageToken } = created;

  return NextResponse.json(
    {
      campaign,
      url: `/swarm/${campaign.slug}`,
      payment: { method: draft.paymentMethod, memo: paymentMemo(campaign.id) },
      // Shown once. Only its SHA-256 is stored; it authorises the sponsor's manage page.
      manageToken,
      manageUrl: `/swarm/${campaign.slug}/manage#${manageToken}`,
    },
    { status: 201 }
  );
}
