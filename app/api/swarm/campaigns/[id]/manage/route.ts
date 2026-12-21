/**
 * Sponsor endpoints (Authorization: Bearer swm_...):
 *   GET   /api/swarm/campaigns/{id}/manage -> the campaign, memo and every submission
 *   PATCH /api/swarm/campaigns/{id}/manage -> edit title, sponsorName, or brief while live
 */
import { NextResponse } from "next/server";
import { paymentMemo } from "@/lib/swarm/catalog";
import { dbCheckManageToken, dbGetCampaign, dbListSubmissions, dbUpdateCampaign } from "@/lib/swarm/db";
import { swarmDb } from "@/lib/swarm/data";
import { bearer } from "@/lib/swarm/auth";
import { limitSwarmWrite, readJsonObject, str } from "@/lib/swarm/http";
import { LIMITS, lengthError, type DraftErrors } from "@/lib/swarm/validate";

const NO_STORE = { "Cache-Control": "private, no-store" };
const LOCKED_FIELDS = ["rewardSats", "maxResults", "durationDays", "paymentMethod", "proofRule", "sponsorUrl"] as const;
const EDIT_FIELDS = ["title", "sponsorName", "brief"] as const;

function fail(status: number, error: string, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error, ...extra }, { status, headers: NO_STORE });
}

async function manageView(db: D1Database, id: string) {
  const campaign = await dbGetCampaign(db, id);
  if (!campaign) return null;
  return {
    campaign,
    memo: paymentMemo(id),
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

  if (LOCKED_FIELDS.some(has)) {
    return fail(409, "Budget, proof rule, and website are locked once the swarm is live.");
  }
  if (!EDIT_FIELDS.some(has)) {
    return fail(400, `Send at least one of ${EDIT_FIELDS.join(", ")}.`);
  }

  try {
    if (!(await dbCheckManageToken(db, id, bearer(req)))) return fail(401, "This manage link is not valid for this campaign.");

    const campaign = await dbGetCampaign(db, id);
    if (!campaign) return fail(404, "Campaign not found.");
    if (campaign.status === "ended") return fail(409, "Ended campaigns cannot be edited.");

    const title = has("title") ? str(body.title) : campaign.title;
    const sponsorName = has("sponsorName") ? str(body.sponsorName) : campaign.sponsor.name;
    const brief = has("brief") ? str(body.brief) : campaign.brief;

    const errors: DraftErrors = {};
    const tErr = lengthError("title", title, LIMITS.title.min, LIMITS.title.max);
    if (tErr) errors.title = tErr;
    const sErr = lengthError("sponsor name", sponsorName, LIMITS.sponsorName.min, LIMITS.sponsorName.max);
    if (sErr) errors.sponsorName = sErr;
    const bErr = lengthError("brief", brief, LIMITS.brief.min, LIMITS.brief.max);
    if (bErr) errors.brief = bErr;
    if (Object.keys(errors).length > 0) return fail(400, "Invalid edit.", { fields: errors });

    const result = await dbUpdateCampaign(db, id, { title, sponsorName, brief });
    if (result === "not-found") return fail(404, "Campaign not found.");
    if (result === "ended") return fail(409, "Ended campaigns cannot be edited.");
    return NextResponse.json(await manageView(db, id), { headers: NO_STORE });
  } catch {
    return fail(503, "Campaign storage is unavailable right now. Try again shortly.");
  }
}
