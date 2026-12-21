/**
 * AIBTC Swarm campaigns.
 *   GET  /api/swarm/campaigns  -> live and ended campaigns, taste swarms included (drafts and unpaid campaigns stay private)
 *   POST /api/swarm/campaigns  -> create an unpaid campaign; returns payment instructions and a one-time manage token
 *   (quick launch with defaults and a free taste: POST /api/swarm/campaigns/quick)
 */
import { NextRequest, NextResponse } from "next/server";
import { isSwarmAsset, isTemplateId, PAYMENT_METHODS, paymentMemo } from "@/lib/swarm/catalog";
import { dbCreateCampaign } from "@/lib/swarm/db";
import { listCampaigns, payToAddress, swarmDb } from "@/lib/swarm/data";
import { limitSwarmWrite, readJsonObject, str } from "@/lib/swarm/http";
import {
  parseAssetReward,
  parseWhole,
  validateBudget,
  validatePayment,
  validateTask,
  type CampaignDraft,
} from "@/lib/swarm/validate";
import { verifySwarmLaunchSignature } from "@/lib/swarm/wallet-auth";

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

  const rawTemplateId = str(body.templateId);
  const draft: CampaignDraft = {
    templateId: rawTemplateId || "find",
    title: str(body.title),
    sponsorName: str(body.sponsorName),
    sponsorUrl: str(body.sponsorUrl),
    brief: str(body.brief),
    proofRule: str(body.proofRule),
    durationDays: typeof body.durationDays === "number" ? body.durationDays : Number(str(body.durationDays)),
    rewardSats: str(body.rewardSats),
    maxResults: str(body.maxResults),
    paymentMethod: str(body.paymentMethod),
  };
  const available = PAYMENT_METHODS.filter((m) => m.availability === "available").map((m) => m.id);
  const errors = {
    ...(rawTemplateId && !isTemplateId(rawTemplateId) ? { templateId: "Unknown template." } : {}),
    ...validateTask(draft),
    ...validateBudget(draft),
    ...validatePayment(draft, available),
  };
  if (Object.keys(errors).length > 0) return NextResponse.json({ error: "Invalid campaign.", fields: errors }, { status: 400 });

  const auth = verifySwarmLaunchSignature({
    creatorAddress: str(body.creatorAddress),
    creatorSignature: str(body.creatorSignature),
    signedAt: str(body.signedAt),
    title: draft.title,
  });
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: 401 });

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
      creatorAddress: auth.address,
    });
  } catch (err) {
    console.error("swarm_create_failed", err instanceof Error ? err.message : String(err));
    return NextResponse.json({ error: "Campaign storage is unavailable right now. Nothing was created or charged; try again shortly." }, { status: 503 });
  }
  const { campaign, manageToken } = created;

  return NextResponse.json(
    {
      campaign,
      // SWARM_PAY_TO is the Stacks address that receives campaign funding. Unset
      // on staging until custody is settled, so no payment can be sent.
      payment: { method: draft.paymentMethod, memo: paymentMemo(campaign.id), address: await payToAddress() },
      // Shown once. Only its SHA-256 is stored; it authorises the sponsor's manage page.
      manageToken,
      manageUrl: `/swarm/${campaign.slug}/manage#${manageToken}`,
    },
    { status: 201 }
  );
}
