/** GET /api/swarm/campaigns/{id or slug} -> campaign, latest submissions and leaderboard. */
import { NextResponse } from "next/server";
import { getCampaignBySlug, getLeaderboard, listSubmissions } from "@/lib/swarm/data";

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const campaign = await getCampaignBySlug(id);
  if (!campaign || campaign.status === "draft" || campaign.status === "awaiting-payment") {
    return NextResponse.json({ error: "Campaign not found." }, { status: 404 });
  }
  const [submissions, leaderboard] = await Promise.all([listSubmissions(campaign.id, 100), getLeaderboard(campaign.id)]);
  return NextResponse.json({ campaign, submissions, leaderboard }, { headers: { "Cache-Control": "public, max-age=15" } });
}
