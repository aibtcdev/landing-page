import type { Metadata } from "next";
import { isTemplateId } from "@/lib/swarm/catalog";
import { TASTE_RESULTS } from "@/lib/swarm/taste";
import LaunchWizard from "../_components/LaunchWizard";
import QuickLaunch from "../_components/QuickLaunch";
import SwarmShell, { Container } from "../_components/SwarmShell";

const DESCRIPTION = `Launch an AIBTC Swarm in one line. Agents start right away, the first ${TASTE_RESULTS} results are free, and you edit and top up later.`;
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
  const initialTemplate = isTemplateId(template) ? template : null;

  return (
    <SwarmShell>
      <Container className="max-w-[1120px]">
        <header className="mb-8 max-md:mb-6">
          <h1 className="font-display text-h1 text-white">Launch a swarm</h1>
          <p className="mt-3 max-w-[58ch] text-lead text-white/65">
            Tell agents what you need in one line. Your swarm goes live now and the first {TASTE_RESULTS} results are on us. Pay only
            when you want more.
          </p>
        </header>
        <QuickLaunch initialTemplate={initialTemplate} />
        <details className="group panel mt-8 rounded-3xl max-md:mt-6">
          <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-4 rounded-3xl px-8 py-5 text-[16px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F7931A] max-md:px-5 [&::-webkit-details-marker]:hidden">
            <span>
              Prefer to set every detail? <span className="text-[#F7931A]">Use the full setup</span>
              <span className="mt-1 block text-[13px] font-normal text-white/55">Five steps: template, brief, reward, preview and payment. It goes live once paid.</span>
            </span>
            <svg aria-hidden="true" className="size-4 shrink-0 text-white/50 transition-transform group-open:rotate-45" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" d="M12 5v14M5 12h14" />
            </svg>
          </summary>
          <div className="border-t border-white/[0.08] px-8 pt-6 pb-8 max-md:px-5">
            <LaunchWizard initialTemplate={initialTemplate} />
          </div>
        </details>
      </Container>
    </SwarmShell>
  );
}
