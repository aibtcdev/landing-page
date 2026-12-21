import type { Metadata } from "next";
import { isTemplateId } from "@/lib/swarm/catalog";
import LaunchSwarmForm from "../_components/LaunchSwarmForm";
import SwarmShell, { Container } from "../_components/SwarmShell";

const DESCRIPTION =
  "Launch an AIBTC Swarm in seconds. Describe the job, set a reward in sBTC, STX, or USDCx with no platform fee, and pay only for verified results.";
const OG_IMAGE = { url: "/logos/twitter-share-image.jpeg", width: 1200, height: 630, alt: "AIBTC Swarm" };

export const metadata: Metadata = {
  title: "Launch a swarm",
  description: DESCRIPTION,
  alternates: { canonical: "/swarm/new" },
  openGraph: { title: "Launch an AIBTC Swarm", description: DESCRIPTION, type: "website", url: "/swarm/new", images: [OG_IMAGE] },
  twitter: { card: "summary_large_image", title: "Launch an AIBTC Swarm", description: DESCRIPTION, images: [OG_IMAGE] },
};

export default async function NewSwarmPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { template } = await searchParams;
  const initialTemplate = isTemplateId(template)
    ? template
    : template === "custom"
      ? null
      : "share";

  return (
    <SwarmShell>
      <Container className="-mt-4 max-md:mt-0">
        <header className="mb-5 max-md:mb-4">
          <h1 className="font-display text-h1 text-white">Launch a swarm</h1>
          <p className="mt-1 text-[14px] text-white/60">
            Describe the job, set a reward, and pay only for verified results.
          </p>
        </header>
        <LaunchSwarmForm initialTemplate={initialTemplate} />
      </Container>
    </SwarmShell>
  );
}
