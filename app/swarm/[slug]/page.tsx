import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCampaignBySlug, getLeaderboard, listSubmissions } from "@/lib/swarm/data";
import { getBtcUsd } from "@/lib/swarm/rate";
import CampaignView from "../_components/CampaignView";
import SwarmShell, { Container } from "../_components/SwarmShell";

// Reads live campaign data from D1 on every request.
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ slug: string }>;
}


function ogImage(slug: string) {
  return { url: `/api/swarm/og/${slug}`, width: 1200, height: 630, alt: "AIBTC Swarm campaign" };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const campaign = await getCampaignBySlug(slug);
  if (!campaign || campaign.status === "draft" || campaign.status === "awaiting-payment") {
    return { title: "Swarm not found" };
  }
  // Document title becomes "{title} | AIBTC" via the root template.
  const title = `${campaign.title} | AIBTC Swarm`;
  return {
    title: campaign.title,
    description: campaign.summary,
    alternates: { canonical: `/swarm/${campaign.slug}` },
    openGraph: {
      title,
      description: campaign.summary,
      type: "website",
      url: `/swarm/${campaign.slug}`,
      images: [ogImage(campaign.slug)],
    },
    twitter: { card: "summary_large_image", title, description: campaign.summary, images: [ogImage(campaign.slug)] },
  };
}

export default async function CampaignPage({ params }: PageProps) {
  const { slug } = await params;
  const campaign = await getCampaignBySlug(slug);
  if (!campaign || campaign.status === "draft" || campaign.status === "awaiting-payment") notFound();
  const [submissions, leaderboard] = await Promise.all([listSubmissions(campaign.id), getLeaderboard(campaign.id)]);
  const btcUsd = await getBtcUsd();

  return (
    <SwarmShell>
      <Container>
        <CampaignView campaign={campaign} submissions={submissions} leaderboard={leaderboard} btcUsd={btcUsd} />
      </Container>
    </SwarmShell>
  );
}
