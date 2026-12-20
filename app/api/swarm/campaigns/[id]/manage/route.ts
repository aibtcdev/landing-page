/**
 * Sponsor endpoints (Authorization: Bearer swm_...):
 *   GET   /api/swarm/campaigns/{id}/manage -> the campaign, payment details and every submission
 *   PATCH /api/swarm/campaigns/{id}/manage -> edit it. Body: any of title, sponsorName, sponsorUrl,
 *         brief, proofRule (always), rewardSats, maxResults, durationDays (only until topped up).
 */
import { NextResponse } from "next/server";
import { paymentMemo } from "@/lib/swarm/catalog";
import { dbCampaignDuration, dbCheckManageToken, dbGetCampaign, dbListSubmissions, dbUpdateCampaign } from "@/lib/swarm/db";
import { payToAddress, swarmDb } from "@/lib/swarm/data";
import { bearer } from "@/lib/swarm/auth";
import { readJsonObject, str } from "@/lib/swarm/http";
import { parseWhole, validateBudget, validateTask, type CampaignDraft } from "@/lib/swarm/validate";

const NO_STORE = { "Cache-Control": "private, no-store" };
const BUDGET_FIELDS = ["rewardSats", "maxResults", "durationDays"] as const;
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
    payment: { method: "sbtc", memo: paymentMemo(id), address: await payToAddress(), totalSats: meta.totalSats },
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
  const { id } = await params;
  const db = await swarmDb();
  if (!db) return fail(503, "Swarm storage is not configured on this deployment.");
  if (!(await dbCheckManageToken(db, id, bearer(req)))) return fail(401, "This manage link is not valid for this campaign.");

  const read = await readJsonObject(req, 16_384);
  if (!read.ok) return read.response;
  const body = read.body;
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
  const editsBudget = BUDGET_FIELDS.some(has);
  if (!editsBudget && !TEXT_FIELDS.some(has)) return fail(400, `Send at least one of ${[...TEXT_FIELDS, ...BUDGET_FIELDS].join(", ")}.`);

  const [campaign, meta] = await Promise.all([dbGetCampaign(db, id), dbCampaignDuration(db, id)]);
  if (!campaign || !meta) return fail(404, "Campaign not found.");
  if (editsBudget && campaign.funded) return fail(409, "Reward, results and duration are fixed once the swarm is topped up.");

  // Unsent fields keep their current value, so the whole campaign is checked as it will be saved.
  const draft: CampaignDraft = {
    templateId: campaign.templateId,
    title: has("title") ? str(body.title) : campaign.title,
    sponsorName: has("sponsorName") ? str(body.sponsorName) : campaign.sponsor.name,
    sponsorUrl: has("sponsorUrl") ? str(body.sponsorUrl) : (campaign.sponsor.url ?? ""),
    brief: has("brief") ? str(body.brief) : campaign.brief,
    proofRule: has("proofRule") ? str(body.proofRule) : campaign.proofRule,
    durationDays: has("durationDays") ? Number(str(body.durationDays)) : meta.durationDays,
    rewardSats: has("rewardSats") ? str(body.rewardSats) : String(campaign.rewardSats),
    maxResults: has("maxResults") ? str(body.maxResults) : String(campaign.maxResults),
    paymentMethod: "sbtc",
  };
  const errors = { ...validateTask(draft), ...validateBudget(draft) };
  if (Object.keys(errors).length > 0) return fail(400, "Invalid edit.", { fields: errors });

  const sponsorUrl = draft.sponsorUrl.trim();
  const result = await dbUpdateCampaign(db, id, {
    title: draft.title,
    sponsorName: draft.sponsorName,
    sponsorUrl: sponsorUrl || null,
    brief: draft.brief,
    proofRule: draft.proofRule,
    ...(editsBudget
      ? { budget: { rewardSats: parseWhole(draft.rewardSats)!, maxResults: parseWhole(draft.maxResults)!, durationDays: draft.durationDays } }
      : {}),
  });
  if (result === "not-found") return fail(404, "Campaign not found.");
  if (result === "funded") return fail(409, "Reward, results and duration are fixed once the swarm is topped up.");
  const view = await manageView(db, id);
  return NextResponse.json(view, { headers: NO_STORE });
}
