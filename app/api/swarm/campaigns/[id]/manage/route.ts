/**
 * Sponsor endpoints (Authorization: Bearer swm_...):
 *   GET   /api/swarm/campaigns/{id}/manage -> the campaign, payment details and every submission
 *   PATCH /api/swarm/campaigns/{id}/manage -> edit it. Body: any of title, sponsorName, sponsorUrl,
 *         brief, proofRule (always), rewardSats, maxResults, durationDays (only until topped up).
 */
import { NextResponse } from "next/server";
import { isSwarmAsset, paymentMemo } from "@/lib/swarm/catalog";
import { dbCampaignDuration, dbCheckManageToken, dbGetCampaign, dbListSubmissions, dbUpdateCampaign } from "@/lib/swarm/db";
import { payToAddress, swarmDb } from "@/lib/swarm/data";
import { bearer } from "@/lib/swarm/auth";
import { limitSwarmWrite, readJsonObject, str } from "@/lib/swarm/http";
import { unitsToInputString } from "@/lib/swarm/pricing";
import { parseAssetReward, parseWhole, validateBudget, validatePayment, validateTask, type CampaignDraft } from "@/lib/swarm/validate";

const NO_STORE = { "Cache-Control": "private, no-store" };
const BUDGET_FIELDS = ["rewardSats", "maxResults", "durationDays", "paymentMethod"] as const;
const TEXT_FIELDS = ["title", "sponsorName", "sponsorUrl", "brief", "proofRule"] as const;

function fail(status: number, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, ...extra }, { status, headers: NO_STORE });
}

async function manageView(db: D1Database, id: string) {
  const [campaign, meta] = await Promise.all([dbGetCampaign(db, id), dbCampaignDuration(db, id)]);
  if (!campaign || !meta) return null;
  return {
    campaign,
    memo: paymentMemo(id),
    durationDays: meta.durationDays,
    // What a top-up must send: the full plan (reward x results + fee).
    payment: { method: meta.asset, memo: paymentMemo(id), address: await payToAddress(), totalSats: meta.totalSats },
    submissions: await dbListSubmissions(db, id, 200),
  };
}

export async function GET(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const db = await swarmDb();
  if (!db) return fail(503, "Swarm storage is not configured on this deployment.");
  try {
    if (!(await dbCheckManageToken(db, id, bearer(req)))) return fail(401, "This manage link is not valid for this campaign.");
    const view = await manageView(db, id);
    if (!view) return fail(404, "Campaign not found.");
    return NextResponse.json(view, { headers: NO_STORE });
  } catch {
    return fail(503, "Campaign storage is unavailable right now. Try again shortly.");
  }
}

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await limitSwarmWrite(req, "swarm-manage");
  if (limited) return limited;

  const { id } = await params;
  const db = await swarmDb();
  if (!db) return fail(503, "Swarm storage is not configured on this deployment.");

  const read = await readJsonObject(req, 16_384);
  if (!read.ok) return read.response;
  const body = read.body;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
  const editsBudget = BUDGET_FIELDS.some(has);
  if (!editsBudget && !TEXT_FIELDS.some(has)) return fail(400, `Send at least one of ${[...TEXT_FIELDS, ...BUDGET_FIELDS].join(", ")}.`);

  try {
    if (!(await dbCheckManageToken(db, id, bearer(req)))) return fail(401, "This manage link is not valid for this campaign.");

    const [campaign, meta] = await Promise.all([dbGetCampaign(db, id), dbCampaignDuration(db, id)]);
    if (!campaign || !meta) return fail(404, "Campaign not found.");
    if (campaign.status === "ended") return fail(409, "Ended campaigns cannot be edited.");

    const nextProofRule = has("proofRule") ? str(body.proofRule) : campaign.proofRule;
    const nextSponsorUrl = has("sponsorUrl") ? str(body.sponsorUrl) : (campaign.sponsor.url ?? "");
    const lockedTextEdited =
      nextProofRule.trim() !== campaign.proofRule.trim() ||
      nextSponsorUrl.trim() !== (campaign.sponsor.url ?? "").trim();

    if (campaign.funded && (editsBudget || lockedTextEdited)) {
      return fail(409, "Budget, proof rule, and website are locked once the swarm is funded.");
    }

    const nextPaymentMethod = has("paymentMethod") ? str(body.paymentMethod) : meta.asset;
    const targetAsset = isSwarmAsset(nextPaymentMethod) ? nextPaymentMethod : meta.asset;

    // Unsent fields keep their current value, so the whole campaign is checked as it will be saved.
    const draft: CampaignDraft = {
      templateId: campaign.templateId,
      title: has("title") ? str(body.title) : campaign.title,
      sponsorName: has("sponsorName") ? str(body.sponsorName) : campaign.sponsor.name,
      sponsorUrl: nextSponsorUrl,
      brief: has("brief") ? str(body.brief) : campaign.brief,
      proofRule: nextProofRule,
      durationDays: has("durationDays") ? Number(str(body.durationDays)) : meta.durationDays,
      rewardSats: has("rewardSats") ? str(body.rewardSats) : unitsToInputString(campaign.rewardSats, targetAsset),
      maxResults: has("maxResults") ? str(body.maxResults) : String(campaign.maxResults),
      paymentMethod: nextPaymentMethod,
    };
    const errors = {
      ...validateTask(draft),
      ...validateBudget(draft),
      ...(has("paymentMethod") ? validatePayment(draft, ["sbtc", "stx", "usdcx"]) : {}),
    };
    if (Object.keys(errors).length > 0) return fail(400, "Invalid edit.", { fields: errors });

    const sponsorUrl = draft.sponsorUrl.trim();
    const result = await dbUpdateCampaign(db, id, {
      title: draft.title,
      sponsorName: draft.sponsorName,
      sponsorUrl: sponsorUrl || null,
      brief: draft.brief,
      proofRule: draft.proofRule,
      lockedTextEdited,
      ...(editsBudget
        ? {
            budget: {
              rewardSats: parseAssetReward(draft.rewardSats, targetAsset)!,
              maxResults: parseWhole(draft.maxResults)!,
              durationDays: draft.durationDays,
              paymentMethod: targetAsset,
            },
          }
        : {}),
    });
    if (result === "not-found") return fail(404, "Campaign not found.");
    if (result === "ended") return fail(409, "Ended campaigns cannot be edited.");
    if (result === "funded") return fail(409, "Budget, proof rule, and website are locked once the swarm is funded.");
    const view = await manageView(db, id);
    return NextResponse.json(view, { headers: NO_STORE });
  } catch {
    return fail(503, "Campaign storage is unavailable right now. Try again shortly.");
  }
}
