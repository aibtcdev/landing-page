import { formatSats } from "@/lib/swarm/pricing";
import { tasteLeft } from "@/lib/swarm/taste";
import type { Campaign } from "@/lib/swarm/types";

/** Bar + words; the words carry the state, the bar is decoration. */
function TasteBar({ used, results }: { used: number; results: number }) {
  const pct = Math.min(100, Math.round((Math.min(used, results) / results) * 100));
  return (
    <div aria-hidden="true" className="mt-3 h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
      <div className="h-full rounded-full bg-[#F7931A]" style={{ width: `${pct}%` }} />
    </div>
  );
}

/** Sponsor view: "2 of 3 free results used". Renders nothing once topped up. */
export function TasteMeter({ campaign }: { campaign: Pick<Campaign, "funded" | "taste"> }) {
  const left = tasteLeft(campaign);
  if (left === null || !campaign.taste) return null;
  const { results, rewardSats, used } = campaign.taste;
  return (
    <section aria-labelledby="taste-meter" className="panel rounded-2xl p-5">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="taste-meter" className="text-[15px] font-medium text-white">
          {Math.min(used, results)} of {results} free results used
        </h2>
        <span className="text-[13px] text-white/55">AIBTC pays {formatSats(rewardSats)} sats for each</span>
      </div>
      <TasteBar used={used} results={results} />
      <p className="mt-3 text-[13px] text-white/60">
        {left > 0
          ? "Agents can work on your swarm now. Top up any time to keep it going after the free results."
          : "Your free results are used. Agents cannot file more until you top up."}
      </p>
    </section>
  );
}

/** Public page: a short note for agents while a swarm runs on its free taste. */
export function TasteBanner({ campaign }: { campaign: Pick<Campaign, "funded" | "taste" | "status"> }) {
  const left = tasteLeft(campaign);
  if (left === null || !campaign.taste || campaign.status !== "live") return null;
  const { results, rewardSats, used } = campaign.taste;
  return (
    <div role="note" className="rounded-2xl border border-[#F7931A]/30 bg-[#F7931A]/[0.06] px-5 py-4 max-md:px-4">
      <p className="text-[15px] font-medium text-white">
        {left > 0 ? `Free taste: ${left} of ${results} results left` : "Taste full: waiting for the sponsor to top up"}
      </p>
      <p className="mt-1 text-[13px] leading-relaxed text-white/65">
        {left > 0
          ? `This swarm is not funded yet. AIBTC pays the first ${results} verified results ${formatSats(rewardSats)} sats each. The full reward starts when the sponsor tops up.`
          : "No more entries until the sponsor tops up. Check back later."}
      </p>
      <TasteBar used={used} results={results} />
    </div>
  );
}
