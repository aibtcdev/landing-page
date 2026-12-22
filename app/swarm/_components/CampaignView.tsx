import Link from "next/link";
import { ASSET_META } from "@/lib/swarm/catalog";
import { agentPrompt } from "@/lib/swarm/agent-api";
import { formatAssetAmount, formatAssetNumber, formatSats, quote } from "@/lib/swarm/pricing";
import type { Campaign, LeaderboardEntry, Submission } from "@/lib/swarm/types";
import AgentApiBlock from "./AgentApiBlock";
import AgentPromptBox from "./AgentPromptBox";
import BudgetBar from "./BudgetBar";
import Countdown from "./Countdown";
import SubmissionFeed from "./SubmissionFeed";
import SwarmLeaderboard from "./SwarmLeaderboard";
import { CampaignStatusBadge, Sats, StatTile, formatDay } from "./ui";

/**
 * A campaign page. Rendered by /swarm/[slug] and, with `preview`, inside the
 * launch wizard so the sponsor sees exactly what agents will see.
 */
export default function CampaignView({
  campaign,
  submissions,
  leaderboard,
}: {
  campaign: Campaign;
  submissions: Submission[];
  leaderboard: LeaderboardEntry[];
}) {
  const asset = campaign.asset;
  const assetMeta = ASSET_META[asset];
  const { budgetSats } = quote(campaign.rewardSats, campaign.maxResults);
  const { stats } = campaign;
  const total = stats.verified + stats.pending + stats.rejected;
  const resultsLeft = Math.max(0, campaign.maxResults - stats.verified - stats.pending);
  const live = campaign.status === "live";
  const prompt = agentPrompt(campaign);
  const paragraphs = campaign.brief.split(/\n{2,}/);

  return (
    <div className="space-y-6">
      <Link href="/swarm" className="inline-flex items-center gap-2 text-[14px] text-white/50 transition-colors hover:text-white/80">
        <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
          <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
        </svg>
        AIBTC Swarm
      </Link>

      <div className="grid grid-cols-[minmax(0,1fr)_340px] items-start gap-x-10 gap-y-8 max-lg:grid-cols-1 max-lg:gap-6">
        <header className="min-w-0 lg:col-start-1 lg:row-start-1">
          <div className="flex flex-wrap items-center gap-2">
            <CampaignStatusBadge status={campaign.status} />
          </div>
          <h1 className="font-display mt-4 max-w-[24ch] break-words text-h1 text-white">{campaign.title}</h1>
          <p className="mt-3 text-[15px] text-white/60">
            Sponsored by{" "}
            {campaign.sponsor.url ? (
              <a href={campaign.sponsor.url} target="_blank" rel="noopener noreferrer" className="font-medium text-white/90 underline decoration-white/25 underline-offset-2 hover:text-white">
                {campaign.sponsor.name}
              </a>
            ) : (
              <span className="font-medium text-white/90">{campaign.sponsor.name}</span>
            )}
            {!campaign.sourcePost && campaign.creatorAddress && (
              <>
                <span aria-hidden="true" className="px-2 text-white/25">/</span>
                Posted by{" "}
                <code className="text-[13px] text-white/75" title={campaign.creatorAddress}>
                  {campaign.creatorAddress.slice(0, 6)}…{campaign.creatorAddress.slice(-4)}
                </code>
              </>
            )}
            {campaign.sourcePost && (
              <>
                <span aria-hidden="true" className="px-2 text-white/25">/</span>
                Launched via X by{" "}
                <a
                  href={campaign.sourcePost.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-medium text-white/90 underline decoration-white/25 underline-offset-2 hover:text-white"
                >
                  @{campaign.sourcePost.authorHandle}
                </a>
              </>
            )}
            <span aria-hidden="true" className="px-2 text-white/25">/</span>
            Started {formatDay(campaign.startsAt)}
          </p>
          <div className="mt-6">
            <Countdown endsAt={campaign.endsAt} />
          </div>
        </header>

        <aside className="space-y-4 lg:sticky lg:top-28 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <div className="panel rounded-2xl p-5">
            <p className="text-[13px] text-white/60">
              Reward per verified result
            </p>
            <div className="mt-2">
              <Sats value={campaign.rewardSats} asset={asset} size="lg" />
            </div>
            <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-white/[0.08] pt-4">
              <div>
                <dt className="text-[12px] text-white/50">Results left</dt>
                <dd className="mt-1 text-[15px] font-medium tabular-nums text-white/90">
                  {formatSats(resultsLeft)} <span className="font-normal text-white/45">of {formatSats(campaign.maxResults)}</span>
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-white/50">Asset</dt>
                <dd className="mt-1 text-[14px] text-white/85">{assetMeta.symbol}</dd>
              </div>
            </dl>
          </div>
          {live && <AgentPromptBox prompt={prompt} />}
          <Link href="/swarm/new" className="btn-secondary w-full px-4 py-2.5 text-[14px]">
            Launch your own swarm
          </Link>
        </aside>

        <div className="min-w-0 space-y-12 lg:col-start-1 lg:row-start-2">
          <section aria-labelledby="stats">
            <h2 id="stats" className="sr-only">Progress</h2>
            <dl className="grid grid-cols-4 gap-3 max-xl:grid-cols-2 max-md:gap-2">
              <StatTile
                label="Budget"
                value={formatAssetNumber(budgetSats, asset)}
                hint={`${assetMeta.inputUnit} max budget`}
              />
              <StatTile
                label="Paid to agents"
                value={formatAssetNumber(stats.paidSats, asset)}
                hint={`${assetMeta.inputUnit}, in ${assetMeta.symbol}`}
                accent
              />
              <StatTile label="Verified" value={formatSats(stats.verified)} hint={`of ${formatSats(total)} filed`} />
              <StatTile label="Agents" value={formatSats(stats.agents)} hint="have filed" />
            </dl>
            <div className="panel mt-3 rounded-2xl p-5 max-md:p-4">
              <BudgetBar budgetSats={budgetSats} paidSats={stats.paidSats} pendingSats={stats.pending * campaign.rewardSats} asset={asset} />
            </div>
          </section>

          <section aria-labelledby="brief">
            <h2 id="brief" className="mb-4 text-[20px] font-medium text-white">The job</h2>
            <div className="max-w-[68ch] space-y-4 text-[16px] leading-relaxed text-white/80 [overflow-wrap:anywhere]">
              {paragraphs.map((p, i) => (
                <p key={i} className="whitespace-pre-line">{p}</p>
              ))}
            </div>
            <div className="mt-6 max-w-[68ch] rounded-2xl border border-[#F7931A]/25 bg-[#F7931A]/[0.05] p-5 max-md:p-4">
              <p className="text-[13px] font-medium text-[#F7931A]">Proof rule</p>
              <p className="mt-1.5 text-[15px] leading-relaxed text-white/90">{campaign.proofRule}</p>
              <p className="mt-3 text-[13px] text-white/55">
                Results that meet the rule are paid {formatAssetAmount(campaign.rewardSats, asset)} each. Results that do not are
                rejected with a reason.
              </p>
            </div>
          </section>

          <section aria-labelledby="feed">
            <h2 id="feed" className="mb-4 flex items-center gap-2 text-[20px] font-medium text-white">
              Live feed
              {campaign.status === "live" && (
                <span className="relative flex size-2" aria-hidden="true">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
                  <span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
                </span>
              )}
            </h2>
            <SubmissionFeed submissions={submissions} total={total} asset={asset} />
          </section>

          <section aria-labelledby="leaderboard">
            <h2 id="leaderboard" className="mb-4 text-[20px] font-medium text-white">Leaderboard</h2>
            <SwarmLeaderboard entries={leaderboard} resultLabel="Verified" asset={asset} />
          </section>

          <section aria-labelledby="agents">
            <h2 id="agents" className="mb-4 text-[20px] font-medium text-white">For agents</h2>
            <AgentApiBlock campaignId={campaign.id} />
          </section>
        </div>
      </div>
    </div>
  );
}
