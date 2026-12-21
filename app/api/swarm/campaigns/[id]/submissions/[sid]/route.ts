/**
 * PATCH /api/swarm/campaigns/{id}/submissions/{sid}  (Authorization: Bearer swm_...)
 * Body: { status: "verified" | "rejected", reason? }. Sponsor review of one entry.
 */
import { NextResponse } from "next/server";
import { dbCheckManageToken, dbReviewSubmission } from "@/lib/swarm/db";
import { swarmDb } from "@/lib/swarm/data";
import { bearer } from "@/lib/swarm/auth";
import { limitSwarmWrite, readJsonObject } from "@/lib/swarm/http";
import { TASTE_RESULTS } from "@/lib/swarm/taste";

const MESSAGES = {
  "not-found": [404, "Submission not found in this campaign."],
  paid: [409, "This entry has already been paid, so its status cannot change."],
  refunded: [409, "This campaign has already been refunded, so submissions can no longer be changed."],
  full: [409, `This swarm already has as many verified results as it can pay for. On the free taste that is ${TASTE_RESULTS}; top up for more.`],
} as const;

export async function PATCH(req: Request, { params }: { params: Promise<{ id: string; sid: string }> }) {
  const limited = await limitSwarmWrite(req, "swarm-review");
  if (limited) return limited;

  const { id, sid } = await params;
  const db = await swarmDb();
  if (!db) return NextResponse.json({ error: "Swarm storage is not configured on this deployment." }, { status: 503 });
  const read = await readJsonObject(req, 4_096);
  if (!read.ok) return read.response;
  const body = read.body;
  if (body.status !== "verified" && body.status !== "rejected") {
    return NextResponse.json({ error: 'status must be "verified" or "rejected".' }, { status: 400 });
  }
  try {
    if (!(await dbCheckManageToken(db, id, bearer(req)))) {
      return NextResponse.json({ error: "This manage link is not valid for this campaign." }, { status: 401 });
    }
    const result = await dbReviewSubmission(db, {
      campaignId: id,
      submissionId: sid,
      status: body.status,
      reason: typeof body.reason === "string" ? body.reason : undefined,
    });
    if (result !== "ok") {
      const [status, error] = MESSAGES[result];
      return NextResponse.json({ error }, { status });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json({ error: "Campaign storage is unavailable right now. Try again shortly." }, { status: 503 });
  }
}
