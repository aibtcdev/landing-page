import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getCampaignBySlug } from "@/lib/swarm/data";
import ManagePanel from "../../_components/ManagePanel";
import SwarmShell, { Container } from "../../_components/SwarmShell";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Manage campaign",
  robots: { index: false, follow: false },
};

export default async function ManagePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const campaign = await getCampaignBySlug(slug);
  if (!campaign) notFound();
  return (
    <SwarmShell>
      <Container className="max-w-[980px]">
        <ManagePanel campaignId={campaign.id} slug={campaign.slug} />
      </Container>
    </SwarmShell>
  );
}
