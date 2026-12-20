import { ASSET_META } from "@/lib/swarm/catalog";
import { formatAssetNumber, paidFraction } from "@/lib/swarm/pricing";
import type { SwarmAsset } from "@/lib/swarm/types";

/**
 * Reward budget: paid, held for results being checked, and still open.
 * Figures are written out beside the bar, so the bar is decoration.
 */
export default function BudgetBar({
  budgetSats,
  paidSats,
  pendingSats,
  asset = "sbtc",
}: {
  budgetSats: number;
  paidSats: number;
  pendingSats: number;
  asset?: SwarmAsset;
}) {
  const paid = paidFraction(paidSats, budgetSats);
  const pending = Math.min(1 - paid, paidFraction(pendingSats, budgetSats));
  const remaining = Math.max(0, budgetSats - paidSats);
  const unit = ASSET_META[asset].inputUnit;
  return (
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <p className="text-[14px] text-white/70">
          <span className="font-medium tabular-nums text-white">{formatAssetNumber(remaining, asset)}</span> of{" "}
          <span className="tabular-nums">{formatAssetNumber(budgetSats, asset)}</span> {unit} left
        </p>
        <p className="text-[13px] tabular-nums text-white/50">{Math.round(paid * 100)}% paid out</p>
      </div>
      <div
        aria-hidden="true"
        className="mt-3 flex h-2.5 w-full overflow-hidden rounded-full bg-white/[0.07]"
      >
        <div className="h-full bg-[#F7931A]" style={{ width: `${paid * 100}%` }} />
        <div
          className="h-full bg-[repeating-linear-gradient(45deg,rgba(247,147,26,0.45)_0_4px,rgba(247,147,26,0.2)_4px_8px)]"
          style={{ width: `${pending * 100}%` }}
        />
      </div>
      <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[12px] text-white/55">
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-sm bg-[#F7931A]" />
          Paid <span className="tabular-nums text-white/80">{formatAssetNumber(paidSats, asset)}</span>
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-sm bg-[#F7931A]/40" />
          Held for checks <span className="tabular-nums text-white/80">{formatAssetNumber(pendingSats, asset)}</span>
        </li>
        <li className="inline-flex items-center gap-1.5">
          <span aria-hidden="true" className="size-2 rounded-sm bg-white/[0.12]" />
          Open <span className="tabular-nums text-white/80">{formatAssetNumber(Math.max(0, remaining - pendingSats), asset)}</span>
        </li>
      </ul>
    </div>
  );
}
