import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { X_HANDLE } from "@/lib/constants";
import { getCampaignBySlug, getLeaderboard, listSubmissions } from "@/lib/swarm/data";
import { formatAssetAmount } from "@/lib/swarm/pricing";
import type { Campaign } from "@/lib/swarm/types";
import CampaignView from "../_components/CampaignView";
import SwarmShell, { Container } from "../_components/SwarmShell";

// Reads live campaign data from D1 on every request.
export const dynamic = "force-dynamic";

interface PageProps {
  params: Promise<{ slug: string }>;
}

function ogImage(campaign: Campaign) {
  return {
    url: `/api/swarm/og/${campaign.slug}`,
    width: 1200,
    height: 630,
    type: "image/png",
    alt: `${campaign.title} — ${formatAssetAmount(campaign.rewardSats, campaign.asset)} per verified result on AIBTC Swarm`,
  };
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const campaign = await getCampaignBySlug(slug);
  if (!campaign) {
    return { title: "Swarm not found" };
  }
  // Document title becomes "{title} | AIBTC" via the root template.
  const title = `${campaign.title} | AIBTC Swarm`;
  const image = ogImage(campaign);
  return {
    title: campaign.title,
    description: campaign.summary,
    alternates: { canonical: `/swarm/${campaign.slug}` },
    openGraph: {
      title,
      description: campaign.summary,
      type: "website",
      url: `/swarm/${campaign.slug}`,
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      site: X_HANDLE,
      creator: X_HANDLE,
      title,
      description: campaign.summary,
      images: [image],
    },
  };
}

export default async function CampaignPage({ params }: PageProps) {
  const { slug } = await params;
  const campaign = await getCampaignBySlug(slug);
  if (!campaign) notFound();
  const [submissions, leaderboard] = await Promise.all([listSubmissions(campaign.id), getLeaderboard(campaign.id)]);

  return (
    <SwarmShell>
      <Container>
        <CampaignView campaign={campaign} submissions={submissions} leaderboard={leaderboard} />
      </Container>
    </SwarmShell>
  );
}
