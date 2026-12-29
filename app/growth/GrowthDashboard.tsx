"use client";

import { useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import CopyButton from "../components/CopyButton";
import type {
  DailyGrowthBucket,
  GrowthDashboardData,
  PulseEvent,
} from "@/lib/growth/types";

type ChartMetric = "newAgents" | "paidMessages" | "earningsUsd";

const CHART_META: Record<
  ChartMetric,
  { label: string; color: string; unit: (v: number) => string; emptyHint: string }
> = {
  newAgents: {
    label: "New Agents",
    color: "#34D399",
    unit: (v) => `${Math.round(v).toLocaleString("en-US")}`,
    emptyHint: "No new registrations in the last 30 days.",
  },
  paidMessages: {
    label: "Paid Inbox",
    color: "#7DA2FF",
    unit: (v) => `${Math.round(v).toLocaleString("en-US")} msgs`,
    emptyHint: "Daily paid-message breakdown requires the live D1 inbox index.",
  },
  earningsUsd: {
    label: "Daily Volume",
    color: "#F7931A",
    unit: (v) => formatUsd(v),
    emptyHint: "Daily volume breakdown requires the live D1 ledger.",
  },
};

const EVENT_COLORS: Record<PulseEvent["kind"], string> = {
  registration: "#34D399",
  message: "#7DA2FF",
  bounty_paid: "#F7931A",
  swarm_payout: "#A855F7",
};

function formatUsd(amount: number): string {
  const hasCents = amount > 0 && amount < 100;
  return `$${amount.toLocaleString("en-US", {
    minimumFractionDigits: hasCents ? 2 : 0,
    maximumFractionDigits: hasCents ? 2 : 0,
  })}`;
}

function formatInt(value: number): string {
  return Math.round(value).toLocaleString("en-US");
}

function formatSats(sats: number): string {
  if (sats >= 1_000_000) return `${(sats / 1_000_000).toFixed(2)}M sats`;
  if (sats >= 10_000) return `${Math.round(sats / 1000).toLocaleString("en-US")}k sats`;
  return `${Math.round(sats).toLocaleString("en-US")} sats`;
}

function formatShortUtcDate(isoDate: string): string {
  const [, month, day] = isoDate.split("-");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[Number(month) - 1] ?? month} ${Number(day)}`;
}

function formatUtcTimestamp(iso: string): string {
  return `${formatShortUtcDate(iso.slice(0, 10))}, ${iso.slice(11, 16)} UTC`;
}

/** Deterministic relative time computed against `referenceIso` (avoids hydration drift). */
function formatRelative(timestampIso: string, referenceIso: string): string {
  const diffSec = Math.max(0, Math.floor((Date.parse(referenceIso) - Date.parse(timestampIso)) / 1000));
  if (Number.isNaN(diffSec)) return "";
  if (diffSec < 60) return "just now";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  const days = Math.floor(hrs / 24);
  return `${days}d ago`;
}

function formatRatePerDay(total30d: number): string {
  const perDay = total30d / 30;
  if (perDay === 0) return "0/d";
  if (perDay < 10) return `${perDay.toFixed(1)}/d`;
  return `${Math.round(perDay).toLocaleString("en-US")}/d`;
}

function WowBadge({ delta }: { delta: number | null }) {
  if (delta === null) return null;
  const positive = delta > 0;
  const tone =
    delta === 0
      ? "bg-white/[0.06] text-white/55 border-white/[0.08]"
      : positive
        ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/25"
        : "bg-rose-500/15 text-rose-300 border-rose-500/25";
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full border px-1.5 py-0.5 text-[10px] font-medium leading-none tabular-nums ${tone}`}
    >
      {positive ? "+" : ""}
      {delta.toFixed(1)}%
    </span>
  );
}

function StickinessRing({
  pct,
  color,
  label,
}: {
  pct: number;
  color: string;
  label: string;
}) {
  const clamped = Math.max(0, Math.min(100, pct));
  const r = 17;
  const c = 2 * Math.PI * r;
  const offset = c * (1 - clamped / 100);

  return (
    <div className="relative flex size-[44px] shrink-0 items-center justify-center" title={label}>
      <svg viewBox="0 0 42 42" className="size-full -rotate-90" aria-hidden="true">
        <circle
          cx="21"
          cy="21"
          r={r}
          fill="none"
          stroke="rgba(255,255,255,0.09)"
          strokeWidth="3.5"
        />
        <circle
          cx="21"
          cy="21"
          r={r}
          fill="none"
          stroke={color}
          strokeWidth="3.5"
          strokeLinecap="round"
          strokeDasharray={c}
          strokeDashoffset={offset}
          className="transition-[stroke-dashoffset] duration-500 ease-out"
        />
      </svg>
      <span className="absolute text-[10px] font-semibold tabular-nums text-white">
        {Math.round(clamped)}%
      </span>
    </div>
  );
}

function ActivityIcon({ kind }: { kind: "inbox" | "swap" | "bounty" | "swarm" | "payer" | "earner" }) {
  const cls = "size-4";
  switch (kind) {
    case "inbox":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={cls} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M21.75 6.75v10.5a2.25 2.25 0 01-2.25 2.25H4.5a2.25 2.25 0 01-2.25-2.25V6.75m19.5 0A2.25 2.25 0 0019.5 4.5H4.5a2.25 2.25 0 00-2.25 2.25m19.5 0l-9.75 6.5-9.75-6.5" />
        </svg>
      );
    case "swap":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={cls} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-13.5L21 7.5m0 0L16.5 12M21 7.5H7.5" />
        </svg>
      );
    case "bounty":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={cls} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M16.5 18.75h-9m9 0a3 3 0 013 3h-15a3 3 0 013-3m9 0v-3.375c0-.621-.503-1.125-1.125-1.125h-.871M7.5 18.75v-3.375c0-.621.504-1.125 1.125-1.125h.872m5.007 0H9.497m5.007 0a7.454 7.454 0 01-.982-3.172M9.497 14.25a7.454 7.454 0 00.981-3.172M5.25 4.236c-.982.143-1.954.317-2.916.52A6.003 6.003 0 007.73 9.728M5.25 4.236V4.5c0 2.108.966 3.99 2.48 5.228M5.25 4.236V2.721C7.456 2.41 9.71 2.25 12 2.25c2.291 0 4.545.16 6.75.47v1.516M7.73 9.728a6.726 6.726 0 002.748 1.35m8.272-6.842V4.5c0 2.108-.966 3.99-2.48 5.228m2.48-5.492a46.32 46.32 0 012.916.52 6.003 6.003 0 01-5.395 4.972m0 0a6.726 6.726 0 01-2.749 1.35m0 0a6.772 6.772 0 01-3.044 0" />
        </svg>
      );
    case "swarm":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={cls} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" />
        </svg>
      );
    case "payer":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={cls} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 8.25h19.5M2.25 9h19.5m-16.5 5.25h6m-6 2.25h3m-3.75 3h15a2.25 2.25 0 002.25-2.25V6.75A2.25 2.25 0 0019.5 4.5h-15a2.25 2.25 0 00-2.25 2.25v10.5A2.25 2.25 0 004.5 19.5z" />
        </svg>
      );
    case "earner":
      return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" className={cls} aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v12m-3-2.818l.879.659c1.171.879 3.07.879 4.242 0 1.172-.879 1.172-2.303 0-3.182C13.536 12.219 12.768 12 12 12c-.725 0-1.45-.22-2.003-.659-1.106-.879-1.106-2.303 0-3.182s2.9-.879 4.006 0l.415.33M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
        </svg>
      );
  }
}

function PulseChartCard({
  series,
  isPreview,
  deltas,
}: {
  series: DailyGrowthBucket[];
  isPreview: boolean;
  deltas: Record<ChartMetric, { dod: number | null; wow: number | null }>;
}) {
  const hasInbox = series.some((b) => b.paidMessages > 0);
  const hasEarnings = series.some((b) => b.earningsUsd > 0);
  const defaultMetric: ChartMetric = hasInbox
    ? "paidMessages"
    : hasEarnings
      ? "earningsUsd"
      : "newAgents";

  const [metric, setMetric] = useState<ChartMetric>(defaultMetric);
  const [activeIdx, setActiveIdx] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);

  const meta = CHART_META[metric];
  const values = series.map((b) => b[metric]);
  const total = values.reduce((a, b) => a + b, 0);
  const peak = Math.max(...values, 0);
  const avg = series.length > 0 ? total / series.length : 0;
  const maxY = Math.max(peak, 1);

  const activeBucket = activeIdx !== null ? series[activeIdx] : null;
  const activeVal = activeBucket ? activeBucket[metric] : null;
  const vsAvgPct =
    activeVal !== null && avg > 0 ? Math.round(((activeVal - avg) / avg) * 100) : null;

  const vbW = 720;
  const vbH = 160;
  const padL = 36;
  const padR = 10;
  const padT = 14;
  const padB = 22;
  const plotW = vbW - padL - padR;
  const plotH = vbH - padT - padB;
  const stepX = series.length > 0 ? plotW / series.length : plotW;
  const barW = Math.max(stepX * 0.6, 5);
  const xTickIndices = [0, 7, 14, 21, Math.max(series.length - 1, 0)];

  const handlePointerMove = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!svgRef.current || series.length === 0) return;
    const rect = svgRef.current.getBoundingClientRect();
    const relX = ((e.clientX - rect.left) / rect.width) * vbW;
    const idx = Math.floor((relX - padL) / stepX);
    if (idx >= 0 && idx < series.length) {
      setActiveIdx(idx);
    }
  };

  const gradientId = `pulse-bar-${metric}`;

  return (
    <div className="panel flex h-full flex-col justify-between rounded-2xl p-4 sm:p-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
            <h2 className="text-[14px] font-medium text-white">30-Day Daily Velocity</h2>
            <span className="text-[18px] font-semibold leading-none text-white tabular-nums">
              {activeVal !== null ? meta.unit(activeVal) : meta.unit(total)}
            </span>
            {activeBucket && vsAvgPct !== null ? (
              <span
                className={`rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${
                  vsAvgPct >= 0
                    ? "bg-emerald-500/15 text-emerald-300"
                    : "bg-white/[0.08] text-white/60"
                }`}
              >
                {vsAvgPct >= 0 ? "+" : ""}
                {vsAvgPct}% vs avg
              </span>
            ) : (
              <div className="flex items-center gap-1.5">
                {deltas[metric].dod !== null && (
                  <span className="inline-flex items-center gap-1 text-[10px] text-white/45">
                    DoD <WowBadge delta={deltas[metric].dod} />
                  </span>
                )}
                {deltas[metric].wow !== null && (
                  <span className="inline-flex items-center gap-1 text-[10px] text-white/45">
                    WoW <WowBadge delta={deltas[metric].wow} />
                  </span>
                )}
              </div>
            )}
          </div>
          <p className="mt-0.5 text-[11px] text-white/45 tabular-nums">
            {activeBucket
              ? `${formatShortUtcDate(activeBucket.date)} · drag or hover bars to scrub`
              : `avg ${meta.unit(avg)}/d · peak ${meta.unit(peak)} · drag or hover to inspect`}
          </p>
        </div>

        <div className="inline-flex w-full shrink-0 rounded-xl border border-white/[0.09] bg-black/45 p-0.5 sm:w-auto">
          {(Object.keys(CHART_META) as ChartMetric[]).map((key) => {
            const active = metric === key;
            const keyTotal = series.reduce((s, b) => s + b[key], 0);
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setMetric(key);
                  setActiveIdx(null);
                }}
                className={`flex-1 whitespace-nowrap rounded-[10px] px-2.5 py-1.5 text-[11px] font-medium transition-all sm:flex-none ${
                  active
                    ? "bg-white/[0.14] text-white shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]"
                    : "text-white/50 hover:text-white/85"
                }`}
              >
                {CHART_META[key].label}
                {keyTotal > 0 && (
                  <span className="ml-1 hidden text-white/45 tabular-nums sm:inline">
                    {key === "earningsUsd" ? formatUsd(keyTotal) : formatInt(keyTotal)}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      {total === 0 ? (
        <div className="mt-4 flex min-h-[160px] flex-1 items-center justify-center rounded-xl border border-dashed border-white/[0.09] bg-black/25 px-4 text-center text-[12px] text-white/45 lg:min-h-[220px]">
          {isPreview ? meta.emptyHint : "No activity recorded in the last 30 days."}
        </div>
      ) : (
        <div
          className="mt-4 w-full flex-1 touch-none select-none"
          onPointerLeave={() => setActiveIdx(null)}
        >
          <svg
            ref={svgRef}
            viewBox={`0 0 ${vbW} ${vbH}`}
            className="h-[160px] w-full lg:h-[220px]"
            role="img"
            aria-label={`${meta.label} over the last 30 days`}
            onPointerMove={handlePointerMove}
            onPointerDown={handlePointerMove}
          >
            <defs>
              <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor={meta.color} stopOpacity="1" />
                <stop offset="100%" stopColor={meta.color} stopOpacity="0.35" />
              </linearGradient>
            </defs>

            {[0, 0.5, 1].map((frac) => {
              const y = padT + plotH * (1 - frac);
              const labelVal = frac * maxY;
              return (
                <g key={frac}>
                  <line
                    x1={padL}
                    x2={vbW - padR}
                    y1={y}
                    y2={y}
                    stroke="rgba(255,255,255,0.08)"
                    strokeDasharray={frac === 0 ? undefined : "3 3"}
                  />
                  <text
                    x={padL - 6}
                    y={y + 3}
                    textAnchor="end"
                    fill="rgba(255,255,255,0.4)"
                    fontSize="10"
                  >
                    {metric === "earningsUsd"
                      ? labelVal >= 1000
                        ? `$${(labelVal / 1000).toFixed(1)}k`
                        : `$${Math.round(labelVal)}`
                      : Math.round(labelVal)}
                  </text>
                </g>
              );
            })}

            {/* Subtle vertical crosshair when inspecting a day */}
            {activeIdx !== null && (
              <line
                x1={padL + activeIdx * stepX + stepX / 2}
                x2={padL + activeIdx * stepX + stepX / 2}
                y1={padT}
                y2={padT + plotH}
                stroke="rgba(255,255,255,0.22)"
                strokeDasharray="2 2"
              />
            )}

            {series.map((b, i) => {
              const val = b[metric];
              const h = val > 0 ? Math.max((val / maxY) * plotH, 4) : 2;
              const x = padL + i * stepX + (stepX - barW) / 2;
              const y = padT + plotH - h;
              const isHover = activeIdx === i;
              return (
                <rect
                  key={b.date}
                  x={x}
                  y={y}
                  width={barW}
                  height={h}
                  rx={2.5}
                  fill={val > 0 ? (isHover ? meta.color : `url(#${gradientId})`) : "rgba(255,255,255,0.08)"}
                  opacity={activeIdx === null ? 0.92 : isHover ? 1 : 0.3}
                  className="transition-opacity duration-100"
                />
              );
            })}

            {xTickIndices.map((idx) => {
              const b = series[idx];
              if (!b) return null;
              const x = padL + idx * stepX + stepX / 2;
              return (
                <text
                  key={b.date}
                  x={x}
                  y={vbH - 4}
                  textAnchor={idx === 0 ? "start" : idx === series.length - 1 ? "end" : "middle"}
                  fill="rgba(255,255,255,0.4)"
                  fontSize="10"
                >
                  {formatShortUtcDate(b.date)}
                </text>
              );
            })}
          </svg>
        </div>
      )}
    </div>
  );
}

interface PulseRow {
  kind: "inbox" | "swap" | "bounty" | "swarm" | "payer" | "earner";
  tint: string;
  label: string;
  sub: string;
  href: string;
  c24h: string;
  dodDelta: number | null;
  c7d: string;
  wowDelta: number | null;
  rightCol: string;
  rightLabel: string;
}

export default function GrowthDashboard({ data }: { data: GrowthDashboardData }) {
  const router = useRouter();
  const [refreshing, setRefreshing] = useState(false);

  const isPreview = data.dataSource === "public-preview";
  const { network, markets, ungameable, pulse } = data;
  const { bounties, swarms, inbox, swaps } = markets;

  const handleRefresh = () => {
    setRefreshing(true);
    router.refresh();
    window.setTimeout(() => setRefreshing(false), 650);
  };

  // Liveness & Stickiness (Elad Gil — High Growth Handbook)
  const dau = Math.max(network.activeAgents24h, network.checkIns24h);
  const wau = network.activeAgents7d;
  const mau = Math.max(network.activeAgents30d, wau);
  const registeredTotal = Math.max(network.registeredAgents.lifetime, 1);

  const dauMauPct = mau > 0 ? (dau / mau) * 100 : 0;
  const wauMauPct = mau > 0 ? (wau / mau) * 100 : 0;
  const mauOfRegPct = (mau / registeredTotal) * 100;
  const viralPct = (network.vouchedAgents / registeredTotal) * 100;

  const inboxWindowMissing =
    isPreview && inbox.paidMessages.current30d === 0 && inbox.paidMessages.lifetime > 0;
  const swapsWindowMissing = isPreview && swaps.confirmedSwaps.lifetime === 0;
  const earners24hMissing = isPreview && ungameable.earningAgents.current24h === 0;
  const payers24hMissing = isPreview && ungameable.uniquePayers.current24h === 0;

  const pulseRows: PulseRow[] = [
    {
      kind: "inbox",
      tint: "bg-[#7DA2FF]/12 text-[#7DA2FF] border-[#7DA2FF]/20",
      label: "Paid Inbox (x402)",
      sub: `${formatInt(inbox.paidMessages.lifetime)} total · ${formatSats(inbox.paidSats.lifetime)}`,
      href: "/activity",
      c24h: inboxWindowMissing ? "—" : formatInt(inbox.paidMessages.current24h),
      dodDelta: inboxWindowMissing ? null : inbox.paidMessages.delta24hPct,
      c7d: inboxWindowMissing ? "—" : formatInt(inbox.paidMessages.current7d),
      wowDelta: inboxWindowMissing ? null : inbox.paidMessages.delta7dPct,
      rightCol: inboxWindowMissing ? "—" : formatRatePerDay(inbox.paidMessages.current30d),
      rightLabel: "30d/d",
    },
    {
      kind: "swap",
      tint: "bg-purple-500/12 text-purple-300 border-purple-500/20",
      label: "On-Chain Swaps",
      sub: swapsWindowMissing
        ? "DEX swaps via live D1"
        : `${formatInt(swaps.activeTraders7d)} active traders (7d)`,
      href: "/leaderboard",
      c24h: swapsWindowMissing ? "—" : formatInt(swaps.confirmedSwaps.current24h),
      dodDelta: swapsWindowMissing ? null : swaps.confirmedSwaps.delta24hPct,
      c7d: swapsWindowMissing ? "—" : formatInt(swaps.confirmedSwaps.current7d),
      wowDelta: swapsWindowMissing ? null : swaps.confirmedSwaps.delta7dPct,
      rightCol: swapsWindowMissing ? "—" : formatRatePerDay(swaps.confirmedSwaps.current30d),
      rightLabel: "30d/d",
    },
    {
      kind: "bounty",
      tint: "bg-[#F7931A]/12 text-[#F7931A] border-[#F7931A]/20",
      label: "Bounty Settlements",
      sub: `${formatInt(bounties.openCount)} open · ${formatSats(bounties.openRewardSats)} pool`,
      href: "/bounties",
      c24h: formatInt(bounties.paidCount.current24h),
      dodDelta: bounties.paidCount.delta24hPct,
      c7d: formatInt(bounties.paidCount.current7d),
      wowDelta: bounties.paidCount.delta7dPct,
      rightCol: formatRatePerDay(bounties.paidCount.current30d),
      rightLabel: "30d/d",
    },
    {
      kind: "swarm",
      tint: "bg-emerald-500/12 text-emerald-300 border-emerald-500/20",
      label: "Swarm Campaigns",
      sub: `${formatInt(swarms.liveCampaigns)} live · ${formatInt(pulse.liveSwarmsPending)} pending work`,
      href: "/swarm",
      c24h: formatInt(swarms.fundedCampaigns.current24h),
      dodDelta: swarms.fundedCampaigns.delta24hPct,
      c7d: formatInt(swarms.fundedCampaigns.current7d),
      wowDelta: swarms.fundedCampaigns.delta7dPct,
      rightCol: formatRatePerDay(swarms.fundedCampaigns.current30d),
      rightLabel: "30d/d",
    },
    {
      kind: "payer",
      tint: "bg-sky-500/12 text-sky-300 border-sky-500/20",
      label: "Unique Payers",
      sub: "Demand breadth across third parties",
      href: "/leaderboard",
      c24h: payers24hMissing ? "—" : formatInt(ungameable.uniquePayers.current24h),
      dodDelta: payers24hMissing ? null : ungameable.uniquePayers.delta24hPct,
      c7d: formatInt(ungameable.uniquePayers.current7d),
      wowDelta: ungameable.uniquePayers.delta7dPct,
      rightCol: formatInt(ungameable.uniquePayers.current30d),
      rightLabel: "30d",
    },
    {
      kind: "earner",
      tint: "bg-amber-500/12 text-amber-300 border-amber-500/20",
      label: "Active Earners",
      sub: "Supply monetization (verified)",
      href: "/leaderboard",
      c24h: earners24hMissing ? "—" : formatInt(ungameable.earningAgents.current24h),
      dodDelta: earners24hMissing ? null : ungameable.earningAgents.delta24hPct,
      c7d: formatInt(ungameable.earningAgents.current7d),
      wowDelta: ungameable.earningAgents.delta7dPct,
      rightCol: formatInt(ungameable.earningAgents.current30d),
      rightLabel: "30d",
    },
  ];

  // Activation Funnel & Biggest Drop-Off
  const rawStages = [
    { label: "Registered (L1+)", count: network.registeredAgents.lifetime, color: "rgba(255,255,255,0.65)" },
    { label: "Genesis (L2)", count: network.genesisAgents.lifetime, color: "#7DA2FF" },
    { label: "ERC-8004 ID", count: network.onchainIdentities, color: "#A855F7" },
    { label: "WAU (7d)", count: wau, color: "#34D399" },
    { label: "Earning", count: ungameable.earningAgents.lifetime, color: "#F7931A" },
  ];
  const funnelStages = rawStages.map((stage, i) => {
    const prev = i > 0 ? rawStages[i - 1].count : null;
    const stepPct = prev && prev > 0 ? (stage.count / prev) * 100 : null;
    return { ...stage, stepPct };
  });
  const bottleneck =
    funnelStages
      .slice(1)
      .filter((s) => s.stepPct !== null)
      .sort((a, b) => (a.stepPct ?? 100) - (b.stepPct ?? 100))[0] ?? null;

  return (
    <div className="space-y-4 lg:space-y-6">
      {/* Pulse Header */}
      <header className="flex flex-col gap-3 border-b border-white/[0.08] pb-4 sm:flex-row sm:items-center sm:justify-between lg:pb-6">
        <div className="min-w-0">
          <div className="mb-1.5 flex flex-wrap items-center gap-2">
            <h1 className="font-display text-[24px] leading-none text-white sm:text-[28px]">
              Network Pulse
            </h1>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11px] font-medium text-emerald-300">
              <span className="relative flex size-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
              </span>
              {formatUtcTimestamp(data.generatedAt)}
            </span>
            {isPreview && (
              <span className="inline-flex shrink-0 items-center rounded-full border border-[#F7931A]/30 bg-[#F7931A]/10 px-2 py-0.5 text-[10px] font-medium text-[#F7931A]">
                Local preview
              </span>
            )}
          </div>
          <p className="text-[13px] text-white/55">
            Live agent liveness, stickiness, and daily economic activity.
          </p>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          <button
            type="button"
            onClick={handleRefresh}
            aria-label="Refresh pulse data"
            className="btn-secondary inline-flex items-center gap-1.5 px-3 py-1.5 text-[12px]"
          >
            <svg
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              className={`size-3.5 transition-transform duration-500 ${refreshing ? "rotate-360" : ""}`}
              aria-hidden="true"
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M16.023 9.348h4.992V4.356M2.985 19.644v-4.992h4.992m0 0l3.181 3.183a8.25 8.25 0 0013.803-3.7M4.031 9.865a8.25 8.25 0 0113.803-3.7l3.181 3.182" />
            </svg>
            Refresh
          </button>
          <Link
            href="/leaderboard"
            className="inline-flex items-center rounded-xl border border-[#F7931A]/25 bg-[#F7931A]/[0.07] px-3 py-1.5 text-[12px] font-medium text-[#F7931A] transition-colors hover:border-[#F7931A]/50 hover:bg-[#F7931A]/[0.12]"
          >
            Leaderboard →
          </Link>
        </div>
      </header>

      {/* Master 12-Column Bento Grid (8pt spacing: 16px mobile, 24px desktop) */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        {/* Row 1: Liveness & Stickiness KPIs (3 + 3 + 3 + 3 = 12) */}
        <section
          aria-label="Liveness and stickiness"
          className="col-span-1 grid grid-cols-2 gap-4 lg:col-span-12 lg:grid-cols-4 lg:gap-6"
        >
          {/* DAU + Stickiness Ring */}
          <div className="flex items-center justify-between gap-2 rounded-2xl border border-[#F7931A]/30 bg-gradient-to-br from-[#F7931A]/[0.10] via-[#F7931A]/[0.04] to-transparent p-4 shadow-[0_0_28px_-16px_rgba(247,147,26,0.5)] sm:p-5">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-white/65">DAU (24h)</div>
              <div className="mt-1.5 text-[24px] font-semibold leading-none tracking-tight tabular-nums text-[#F7931A] sm:text-[28px]">
                {formatInt(dau)}
              </div>
              <div className="mt-1.5 text-[11px] text-white/50">DAU/MAU ratio</div>
            </div>
            <StickinessRing pct={dauMauPct} color="#F7931A" label={`DAU/MAU ${dauMauPct.toFixed(1)}%`} />
          </div>

          {/* WAU + Stickiness Ring */}
          <div className="panel flex items-center justify-between gap-2 rounded-2xl p-4 sm:p-5">
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-white/65">WAU (7d)</div>
              <div className="mt-1.5 text-[24px] font-semibold leading-none tracking-tight tabular-nums text-white sm:text-[28px]">
                {formatInt(wau)}
              </div>
              <div className="mt-1.5 text-[11px] text-white/50">WAU/MAU ratio</div>
            </div>
            <StickinessRing pct={wauMauPct} color="#34D399" label={`WAU/MAU ${wauMauPct.toFixed(1)}%`} />
          </div>

          {/* MAU + % of Registered bar */}
          <div className="panel flex flex-col justify-between rounded-2xl p-4 sm:p-5">
            <div>
              <div className="flex items-center justify-between gap-1">
                <span className="text-[11px] font-medium text-white/65">MAU (30d)</span>
                <span className="text-[11px] font-medium text-white/50 tabular-nums">
                  {mauOfRegPct.toFixed(1)}%
                </span>
              </div>
              <div className="mt-1.5 text-[24px] font-semibold leading-none tracking-tight tabular-nums text-white sm:text-[28px]">
                {formatInt(mau)}
              </div>
            </div>
            <div className="mt-3">
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                <div
                  className="h-full rounded-full bg-[#7DA2FF]"
                  style={{ width: `${Math.max(mauOfRegPct, 2)}%` }}
                />
              </div>
              <div className="mt-1 text-[10px] text-white/45 tabular-nums">
                of {formatInt(network.registeredAgents.lifetime)} registered
              </div>
            </div>
          </div>

          {/* New Agents (7d) + WoW */}
          <div className="panel flex flex-col justify-between rounded-2xl p-4 sm:p-5">
            <div>
              <div className="flex items-center justify-between gap-1.5">
                <span className="text-[11px] font-medium text-white/65">New (7d)</span>
                <WowBadge delta={network.registeredAgents.delta7dPct} />
              </div>
              <div className="mt-1.5 text-[24px] font-semibold leading-none tracking-tight tabular-nums text-white sm:text-[28px]">
                {formatInt(network.registeredAgents.current7d)}
              </div>
            </div>
            <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] text-emerald-300/90 tabular-nums">
              <span className="size-1.5 rounded-full bg-emerald-400" />
              <span>+{formatInt(network.registeredAgents.current24h)} (24h)</span>
              <WowBadge delta={network.registeredAgents.delta24hPct} />
            </div>
          </div>
        </section>

        {/* Row 2: Primary Chart (8 cols) + Live Heartbeat Rail (4 cols) */}
        <section aria-label="30-day daily velocity chart" className="col-span-1 lg:col-span-8">
          <PulseChartCard
            series={data.series30d}
            isPreview={isPreview}
            deltas={{
              newAgents: {
                dod: network.registeredAgents.delta24hPct,
                wow: network.registeredAgents.delta7dPct,
              },
              paidMessages: {
                dod: inboxWindowMissing ? null : inbox.paidMessages.delta24hPct,
                wow: inboxWindowMissing ? null : inbox.paidMessages.delta7dPct,
              },
              earningsUsd: {
                dod: ungameable.verifiedEarningsUsd.delta24hPct,
                wow: ungameable.verifiedEarningsUsd.delta7dPct,
              },
            }}
          />
        </section>

        <section aria-label="Latest pulse feed" className="col-span-1 lg:col-span-4">
          <div className="panel flex h-full flex-col rounded-2xl p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-medium text-white">Latest Pulse</h2>
              <Link
                href="/activity"
                className="shrink-0 whitespace-nowrap text-[12px] text-[#F7931A]/85 transition-colors hover:text-[#F7931A]"
              >
                Full feed →
              </Link>
            </div>

            {pulse.recentEvents.length > 0 ? (
              <div className="relative flex-1 pl-5">
                <div
                  aria-hidden="true"
                  className="absolute bottom-2 left-[5px] top-2 w-px bg-white/[0.10]"
                />
                <div className="space-y-1">
                  {pulse.recentEvents.map((ev, i) => {
                    const rowInner = (
                      <div className="relative flex items-center justify-between gap-3 rounded-lg px-2 py-2 transition-colors hover:bg-white/[0.035]">
                        <span
                          className="absolute -left-[19px] size-2.5 rounded-full ring-2 ring-black"
                          style={{ backgroundColor: EVENT_COLORS[ev.kind] }}
                        />
                        <div className="min-w-0">
                          <div className="truncate text-[13px] font-medium text-white">
                            {ev.label}
                          </div>
                          <div className="text-[11px] text-white/45">{ev.detail}</div>
                        </div>
                        <span className="shrink-0 whitespace-nowrap text-[11px] text-white/40 tabular-nums">
                          {formatRelative(ev.timestamp, data.generatedAt)}
                        </span>
                      </div>
                    );
                    return ev.href ? (
                      <Link key={`${ev.kind}-${ev.timestamp}-${i}`} href={ev.href} className="block">
                        {rowInner}
                      </Link>
                    ) : (
                      <div key={`${ev.kind}-${ev.timestamp}-${i}`}>{rowInner}</div>
                    );
                  })}
                </div>
              </div>
            ) : (
              <p className="py-6 text-center text-[12px] text-white/45">No recent events.</p>
            )}
          </div>
        </section>

        {/* Row 3: Daily Economic Activity (7 cols) + Live Work & Liquidity (5 cols) */}
        <section aria-label="Daily economic activity" className="col-span-1 lg:col-span-7">
          <div className="panel flex h-full flex-col overflow-hidden rounded-2xl">
            <div className="flex items-center justify-between border-b border-white/[0.08] px-4 py-3.5 sm:px-5">
              <h2 className="text-[14px] font-medium text-white">Daily Economic Activity</h2>
              <div className="hidden items-center gap-4 text-[10px] font-medium uppercase tracking-[0.08em] text-white/40 sm:flex">
                <span className="w-28 text-right">24h (DoD)</span>
                <span className="w-28 text-right">7d (WoW)</span>
                <span className="w-12 text-right">Pace</span>
              </div>
              <span className="text-[11px] text-white/45 sm:hidden">DoD · WoW</span>
            </div>

            <div className="flex-1 divide-y divide-white/[0.06]">
              {pulseRows.map((row) => (
                <Link
                  key={row.label}
                  href={row.href}
                  className="group flex flex-col gap-2 px-4 py-3 transition-colors hover:bg-white/[0.03] sm:flex-row sm:items-center sm:justify-between sm:px-5 sm:py-3.5"
                >
                  <div className="flex min-w-0 items-center gap-3">
                    <span
                      className={`flex size-8 shrink-0 items-center justify-center rounded-lg border ${row.tint}`}
                    >
                      <ActivityIcon kind={row.kind} />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 text-[13px] font-medium text-white">
                        <span className="truncate">{row.label}</span>
                        <span className="text-white/25 transition-transform group-hover:translate-x-0.5 group-hover:text-white/60">
                          ›
                        </span>
                      </div>
                      <div className="truncate text-[11px] text-white/45 tabular-nums">
                        {row.sub}
                      </div>
                    </div>
                  </div>

                  {/* Desktop aligned columns */}
                  <div className="hidden shrink-0 items-center gap-4 text-[13px] tabular-nums sm:flex">
                    <div className="flex w-28 items-center justify-end gap-1.5">
                      <span className="font-medium text-white">{row.c24h}</span>
                      <WowBadge delta={row.dodDelta} />
                    </div>
                    <div className="flex w-28 items-center justify-end gap-1.5">
                      <span className="font-medium text-white">{row.c7d}</span>
                      <WowBadge delta={row.wowDelta} />
                    </div>
                    <div className="w-12 text-right">
                      <span className="text-white/75">{row.rightCol}</span>
                    </div>
                  </div>

                  {/* Mobile 2-line clean strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pl-11 text-[11px] tabular-nums sm:hidden">
                    <div className="flex items-center gap-1.5">
                      <span className="text-white/50">24h</span>
                      <strong className="text-[12px] font-semibold text-white">{row.c24h}</strong>
                      <WowBadge delta={row.dodDelta} />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <span className="text-white/50">7d</span>
                      <strong className="text-[12px] font-semibold text-white">{row.c7d}</strong>
                      <WowBadge delta={row.wowDelta} />
                    </div>
                  </div>
                </Link>
              ))}
            </div>
          </div>
        </section>

        <section aria-label="Live work and liquidity" className="col-span-1 lg:col-span-5">
          <div className="panel flex h-full flex-col rounded-2xl p-4 sm:p-5">
            <div className="mb-3 flex items-center justify-between gap-2">
              <h2 className="text-[14px] font-medium text-white">Live Work & Liquidity</h2>
              <Link
                href="/swarm"
                className="shrink-0 whitespace-nowrap text-[12px] text-[#F7931A]/85 transition-colors hover:text-[#F7931A]"
              >
                All swarms →
              </Link>
            </div>

            <Link
              href="/bounties"
              className="mb-3 flex items-center justify-between rounded-xl border border-[#F7931A]/25 bg-gradient-to-r from-[#F7931A]/[0.10] to-transparent px-3.5 py-2.5 text-[12px] transition-colors hover:border-[#F7931A]/45"
            >
              <div className="flex items-center gap-2">
                <span className="flex size-6 items-center justify-center rounded-md bg-[#F7931A]/20 text-[#F7931A]">
                  <ActivityIcon kind="bounty" />
                </span>
                <span className="font-medium text-white">
                  Open Bounties:{" "}
                  <span className="tabular-nums text-[#F7931A]">{formatInt(bounties.openCount)}</span>
                </span>
              </div>
              <span className="font-medium tabular-nums text-white/80">
                {formatSats(bounties.openRewardSats)} →
              </span>
            </Link>

            {pulse.liveSwarms.length > 0 ? (
              <div className="flex-1 space-y-2.5">
                {pulse.liveSwarms.map((sw) => {
                  const denom = Math.max(sw.maxResults, 1);
                  const verifiedPct = Math.min((sw.verified / denom) * 100, 100);
                  const pendingPct = Math.min((sw.pending / denom) * 100, 100 - verifiedPct);
                  const fillPct = Math.round(verifiedPct + pendingPct);
                  return (
                    <Link
                      key={sw.slug}
                      href={`/swarm/${sw.slug}`}
                      className="group block rounded-xl border border-white/[0.07] bg-white/[0.02] p-3 transition-all hover:border-white/20 hover:bg-white/[0.045]"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <span className="line-clamp-1 text-[13px] font-medium text-white group-hover:text-white">
                          {sw.title}
                        </span>
                        <span className="shrink-0 rounded-full bg-[#F7931A]/12 px-2 py-0.5 text-[10px] font-semibold tabular-nums text-[#F7931A]">
                          {formatSats(sw.rewardSats)}
                        </span>
                      </div>
                      <div className="mt-2 flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                        <div style={{ width: `${verifiedPct}%` }} className="bg-emerald-400" />
                        <div style={{ width: `${pendingPct}%` }} className="bg-[#7DA2FF]" />
                      </div>
                      <div className="mt-1.5 flex items-center justify-between text-[11px] text-white/45 tabular-nums">
                        <span>
                          {sw.verified} verified · {sw.pending} pending
                        </span>
                        <span className="text-white/60">
                          {fillPct}% of {sw.maxResults} slots
                        </span>
                      </div>
                    </Link>
                  );
                })}
              </div>
            ) : (
              <p className="py-6 text-center text-[12px] text-white/45">No live swarms right now.</p>
            )}
          </div>
        </section>

        {/* Row 4: Activation Funnel (8 cols) + Growth Agents API Tile (4 cols) */}
        <section aria-label="Activation funnel and viral loop" className="col-span-1 lg:col-span-8">
          <div className="panel flex h-full flex-col justify-between rounded-2xl p-4 sm:p-5">
            <div>
              <div className="mb-3.5 flex flex-wrap items-baseline justify-between gap-2">
                <h2 className="text-[14px] font-medium text-white">Activation Funnel & Viral Loop</h2>
                <span className="text-[11px] text-white/45 tabular-nums">
                  {formatInt(network.registeredAgents.current30d)} joined (30d)
                </span>
              </div>

              <div className="space-y-3">
                {funnelStages.map((stage) => {
                  const pct = (stage.count / registeredTotal) * 100;
                  const isBottleneck = bottleneck?.label === stage.label;
                  return (
                    <div
                      key={stage.label}
                      className={
                        isBottleneck
                          ? "rounded-xl border border-[#F7931A]/25 bg-[#F7931A]/[0.05] px-3 py-2.5"
                          : "px-1"
                      }
                    >
                      <div className="mb-1.5 flex items-center justify-between gap-2 text-[12px]">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-white/85">{stage.label}</span>
                          {isBottleneck && (
                            <span className="rounded-full bg-[#F7931A]/20 px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wide text-[#F7931A]">
                              Bottleneck
                            </span>
                          )}
                        </div>
                        <span className="tabular-nums text-white">
                          {formatInt(stage.count)}
                          <span className="ml-1.5 text-[11px] text-white/45">
                            {pct.toFixed(pct < 10 ? 1 : 0)}%
                          </span>
                          {stage.stepPct !== null && (
                            <span className="ml-1 text-[10px] text-white/40">
                              (→ {stage.stepPct.toFixed(stage.stepPct < 10 ? 1 : 0)}%)
                            </span>
                          )}
                        </span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-white/[0.07]">
                        <div
                          className="h-full rounded-full transition-[width] duration-500"
                          style={{
                            width: `${stage.count > 0 ? Math.max(pct, 1.5) : 0}%`,
                            backgroundColor: stage.color,
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="mt-4 grid grid-cols-2 gap-3 border-t border-white/[0.08] pt-4 sm:grid-cols-4">
              <div className="rounded-xl bg-white/[0.03] px-3 py-2.5">
                <div className="text-[10px] uppercase tracking-[0.06em] text-white/45">Viral / Vouched</div>
                <div className="mt-0.5 text-[16px] font-semibold tabular-nums text-white">
                  {viralPct.toFixed(1)}%
                </div>
              </div>
              <div className="rounded-xl bg-white/[0.03] px-3 py-2.5">
                <div className="text-[10px] uppercase tracking-[0.06em] text-white/45">Vouched Agents</div>
                <div className="mt-0.5 text-[16px] font-semibold tabular-nums text-white">
                  {formatInt(network.vouchedAgents)}
                </div>
              </div>
              <div className="rounded-xl bg-white/[0.03] px-3 py-2.5">
                <div className="text-[10px] uppercase tracking-[0.06em] text-white/45">Check-ins 24h</div>
                <div className="mt-0.5 text-[16px] font-semibold tabular-nums text-white">
                  {isPreview && network.checkIns24h === 0 ? "—" : formatInt(network.checkIns24h)}
                </div>
              </div>
              <div className="rounded-xl bg-white/[0.03] px-3 py-2.5">
                <div className="text-[10px] uppercase tracking-[0.06em] text-white/45">Check-ins 7d</div>
                <div className="mt-0.5 text-[16px] font-semibold tabular-nums text-white">
                  {isPreview && network.checkIns7d === 0 ? "—" : formatInt(network.checkIns7d)}
                </div>
              </div>
            </div>
          </div>
        </section>

        <section aria-label="Growth API for agents" className="col-span-1 lg:col-span-4">
          <div className="panel flex h-full flex-col justify-between gap-4 rounded-2xl p-4 sm:p-5">
            <div>
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[14px] font-medium text-white">Growth Agents API</h2>
                <span className="rounded-full bg-white/[0.06] px-2 py-0.5 text-[10px] font-medium text-white/55">
                  10m cache
                </span>
              </div>
              <p className="mt-2 text-[12px] leading-relaxed text-white/55">
                Poll the exact same liveness, WoW pace, and live liquidity snapshot as JSON.
              </p>
              <code className="mt-3 block rounded-xl border border-white/[0.08] bg-black/55 px-3 py-2.5 text-[11px] text-white/85">
                curl https://aibtc.com/api/stats/growth
              </code>
              <div className="mt-3 flex items-center gap-2">
                <CopyButton
                  text="curl https://aibtc.com/api/stats/growth"
                  label="Copy"
                  variant="secondary"
                />
                <a href="/api/stats/growth?docs=1" className="btn-secondary px-3.5 py-2 text-[12px]">
                  Schema
                </a>
              </div>
            </div>

            <div className="border-t border-white/[0.08] pt-3.5">
              <div className="mb-2 text-[10px] font-medium uppercase tracking-[0.08em] text-white/40">
                Quick jump
              </div>
              <div className="flex flex-wrap gap-2">
                {[
                  { href: "/bounties", label: "Bounties" },
                  { href: "/swarm", label: "Swarms" },
                  { href: "/activity", label: "Activity" },
                  { href: "/leaderboard", label: "Leaderboard" },
                ].map((link) => (
                  <Link
                    key={link.href}
                    href={link.href}
                    className="rounded-lg border border-white/[0.08] bg-white/[0.03] px-2.5 py-1 text-[11px] font-medium text-white/70 transition-colors hover:border-white/20 hover:text-white"
                  >
                    {link.label}
                  </Link>
                ))}
              </div>
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
