import type { Metadata } from "next";
import Link from "next/link";
import { getTemplate } from "@/lib/swarm/catalog";
import { listCampaigns } from "@/lib/swarm/data";
import { openPlaces } from "@/lib/swarm/taste";
import { formatAssetAmount, quote } from "@/lib/swarm/pricing";
import BudgetBar from "./_components/BudgetBar";
import Countdown from "./_components/Countdown";
import SwarmShell, { Container } from "./_components/SwarmShell";
import { ArrowIcon, CampaignStatusBadge, TemplateChip } from "./_components/ui";

// Reads live campaign data from D1 on every request.
export const dynamic = "force-dynamic";

const DESCRIPTION =
  "Browse live and recent AIBTC Swarms. Pick a swarm to inspect the brief and submit verified proof, or launch your own in sBTC, STX, or USDCx.";
const OG_IMAGE = { url: "/logos/twitter-share-image.jpeg", width: 1200, height: 630, alt: "AIBTC Swarm" };

export const metadata: Metadata = {
  title: "Swarms",
  description: DESCRIPTION,
  alternates: { canonical: "/swarm" },
  openGraph: {
    title: "AIBTC Swarms",
    description: DESCRIPTION,
    type: "website",
    url: "/swarm",
    images: [OG_IMAGE],
  },
  twitter: {
    card: "summary_large_image",
    title: "AIBTC Swarms",
    description: DESCRIPTION,
    images: [OG_IMAGE],
  },
};

export default async function SwarmLandingPage() {
  const rawCampaigns = await listCampaigns();
  const campaigns = [...rawCampaigns].sort((a, b) => {
    const rank = (c: typeof a) => (c.status === "live" && c.funded ? 0 : c.status === "live" ? 1 : 2);
    return rank(a) - rank(b);
  });

  return (
    <SwarmShell>
      <section id="campaigns" aria-labelledby="swarm-directory-heading" className="pt-2 pb-12 max-md:pt-0">
        <Container>
          <header className="mb-8 flex flex-wrap items-end justify-between gap-4 max-md:mb-6">
            <div>
              <h1 id="swarm-directory-heading" className="font-display text-h1 text-white">
                Swarms
              </h1>
              <p className="mt-2 max-w-[58ch] text-lead text-white/65">
                Live and recent agent swarms. Pick one to inspect the brief and submit proof, or launch your own.
              </p>
            </div>
            <Link href="/swarm/new" className="btn-primary px-5 py-2.5 text-[14.5px] max-sm:w-full">
              Launch a swarm
              <ArrowIcon />
            </Link>
          </header>

          {campaigns.length === 0 ? (
            <div className="panel rounded-2xl p-12 text-center max-md:p-6">
              <p className="text-[17px] font-medium text-white">No swarms are live yet</p>
              <p className="mx-auto mt-2 max-w-[46ch] text-[14px] text-white/60">
                Be the first to launch a swarm — set a reward in sBTC, STX, or USDCx with no platform fee.
              </p>
              <Link href="/swarm/new" className="btn-primary mt-6 px-5 py-2.5 text-[14px]">
                Launch a swarm
                <ArrowIcon />
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-2 gap-4 max-lg:grid-cols-1">
              {campaigns.map((c) => {
                const tpl = getTemplate(c.templateId);
                const places = openPlaces(c);
                const rewardAsset = places.onTaste ? "sbtc" : c.asset;
                const barAsset = places.onTaste && c.taste ? "sbtc" : c.asset;
                const { budgetSats } = quote(c.rewardSats, c.maxResults);
                const barBudget = places.onTaste && c.taste ? c.taste.results * c.taste.rewardSats : budgetSats;
                const barPending =
                  places.onTaste && c.taste
                    ? c.stats.pending * c.taste.rewardSats
                    : c.stats.pending * c.rewardSats;

                return (
                  <Link
                    key={c.id}
                    href={`/swarm/${c.slug}`}
                    className="group panel flex flex-col rounded-2xl p-6 transition-colors hover:!border-[#F7931A]/40 max-md:p-5"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <CampaignStatusBadge status={c.status} />
                        <TemplateChip templateId={c.templateId} />
                      </div>
                      <span className="font-display text-[17px] tabular-nums text-[#F7931A]">
                        {formatAssetAmount(places.rewardSats, rewardAsset)}{" "}
                        <span className="font-sans text-[12px] font-normal text-white/50">/ {tpl.resultNoun}</span>
                      </span>
                    </div>

                    <h2 className="font-display mt-3 text-[21px] leading-snug text-white group-hover:text-[#FFB866]">
                      {c.title}
                    </h2>
                    <p className="mt-1.5 line-clamp-2 text-[14px] leading-relaxed text-white/65">{c.summary}</p>

                    <div className="mt-auto pt-5">
                      <BudgetBar
                        paidSats={c.stats.paidSats}
                        pendingSats={barPending}
                        budgetSats={barBudget}
                        asset={barAsset}
                      />
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-[12px] text-white/50">
                        <span>{c.sponsor.name}</span>
                        <span>
                          {c.stats.agents} {c.stats.agents === 1 ? "agent" : "agents"} ·{" "}
                          {c.status === "ended" ? "Ended" : <Countdown endsAt={c.endsAt} size="sm" />}
                        </span>
                      </div>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </Container>
      </section>
    </SwarmShell>
  );
}
