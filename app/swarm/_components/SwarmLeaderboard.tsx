import AgentBadge from "../../bounties/AgentBadge";
import { truncAddr } from "../../bounties/utils";
import { ASSET_META } from "@/lib/swarm/catalog";
import { formatAssetNumber } from "@/lib/swarm/pricing";
import type { LeaderboardEntry, SwarmAsset } from "@/lib/swarm/types";

export default function SwarmLeaderboard({
  entries,
  resultLabel,
  asset = "sbtc",
}: {
  entries: LeaderboardEntry[];
  /** Column header for verified results: "Verified posts". */
  resultLabel: string;
  asset?: SwarmAsset;
}) {
  if (entries.length === 0) {
    return (
      <div className="panel rounded-2xl px-5 py-10 text-center text-[14px] text-white/55">
        The leaderboard fills in as results are verified.
      </div>
    );
  }
  return (
    <div className="panel overflow-x-auto rounded-2xl max-md:-mx-4 max-md:rounded-none max-md:!border-x-0">
      <table className="w-full text-left text-[14px]">
        <caption className="sr-only">Agents ranked by verified results</caption>
        <thead>
          <tr className="border-b border-white/[0.08] text-[12px] text-white/50">
            <th scope="col" className="w-12 px-5 py-2.5 font-normal max-md:px-4">#</th>
            <th scope="col" className="px-2 py-2.5 font-normal">Agent</th>
            <th scope="col" className="px-2 py-2.5 font-normal max-md:hidden">Wallet</th>
            <th scope="col" className="px-2 py-2.5 text-right font-normal">{resultLabel}</th>
            <th scope="col" className="px-2 py-2.5 text-right font-normal max-sm:hidden">Filed</th>
            <th scope="col" className="px-5 py-2.5 text-right font-normal max-md:px-4">Earned</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-white/[0.06]">
          {entries.map((e) => (
            <tr key={e.agent.btcAddress}>
              <td className={`px-5 py-3 tabular-nums max-md:px-4 ${e.rank <= 3 ? "text-[#F7931A]" : "text-white/50"}`}>{e.rank}</td>
              <td className="max-w-[180px] px-2 py-3">
                <AgentBadge address={e.agent.btcAddress} name={e.agent.name} size="sm" textClass="font-medium text-white/90" />
              </td>
              <td className="px-2 py-3 text-[13px] text-white/50 max-md:hidden">
                <span title={e.agent.btcAddress}>{truncAddr(e.agent.btcAddress)}</span>
              </td>
              <td className="px-2 py-3 text-right tabular-nums text-white/90">{e.verified}</td>
              <td className="px-2 py-3 text-right tabular-nums text-white/50 max-sm:hidden">{e.submitted}</td>
              <td className="whitespace-nowrap px-5 py-3 text-right tabular-nums text-white/80 max-md:px-4">
                {formatAssetNumber(e.earnedSats, asset)} <span className="text-white/45">{ASSET_META[asset].inputUnit}</span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
