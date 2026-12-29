"use client";

import { useState } from "react";
import Link from "next/link";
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
    label: "Daily Volume ($)",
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
      ? "bg-white/[0.06] text-white/55"
      : positive
        ? "bg-emerald-500/15 text-emerald-300"
        : "bg-rose-500/15 text-rose-300";
  return (
    <span
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-full px-1.5 py-0.5 text-[10px] font-medium tabular-nums ${tone}`}
    >
      {positive ? "+" : ""}
      {delta.toFixed(1)}%
    </span>
  );
}

function LivenessCard({
  label,
  value,
  sub,
  badge,
  accent = false,
}: {
  label: string;
  value: string;
  sub: string;
  badge?: React.ReactNode;
  accent?: boolean;
}) {
  return (
    <div
      className={`flex flex-col justify-between rounded-xl border p-3 sm:p-3.5 ${
        accent ? "border-[#F7931A]/30 bg-[#F7931A]/[0.06]" : "panel"
      }`}
    >
      <div className="flex items-center justify-between gap-1.5">
        <span className="text-[11px] font-medium text-white/60 sm:text-[12px]">{label}</span>
        {badge}
      </div>
      <div
        className={`mt-1.5 text-[20px] font-semibold leading-tight tracking-tight tabular-nums sm:text-[24px] ${
          accent ? "text-[#F7931A]" : "text-white"
        }`}
      >
        {value}
      </div>
      <div className="mt-1 truncate text-[11px] text-white/50 tabular-nums">{sub}</div>
    </div>
  );
}

function PulseChartCard({
  series,
  isPreview,
}: {
  series: DailyGrowthBucket[];
  isPreview: boolean;
}) {
  const hasInbox = series.some((b) => b.paidMessages > 0);
  const hasEarnings = series.some((b) => b.earningsUsd > 0);
  const defaultMetric: ChartMetric = hasInbox
    ? "paidMessages"
    : hasEarnings
      ? "earningsUsd"
      : "newAgents";

  const [metric, setMetric] = useState<ChartMetric>(defaultMetric);
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const meta = CHART_META[metric];
  const values = series.map((b) => b[metric]);
  const total = values.reduce((a, b) => a + b, 0);
  const peak = Math.max(...values, 0);
  const avg = series.length > 0 ? total / series.length : 0;
  const maxY = Math.max(peak, 1);

  const activeBucket = hoverIdx !== null ? series[hoverIdx] : null;
  const activeVal = activeBucket ? activeBucket[metric] : null;

  const vbW = 720;
  const vbH = 148;
  const padL = 38;
  const padR = 10;
  const padT = 12;
  const padB = 22;
  const plotW = vbW - padL - padR;
  const plotH = vbH - padT - padB;
  const stepX = series.length > 0 ? plotW / series.length : plotW;
  const barW = Math.max(stepX * 0.62, 4);
  const xTickIndices = [0, 7, 14, 21, Math.max(series.length - 1, 0)];

  return (
    <div className="panel rounded-xl p-3.5 sm:p-4">
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-[13px] font-medium text-white">30-Day Daily Velocity</h2>
          <span className="text-[16px] font-semibold text-white tabular-nums">
            {activeVal !== null ? meta.unit(activeVal) : meta.unit(total)}
          </span>
          <span className="text-[11px] text-white/45 tabular-nums">
            {activeBucket
              ? formatShortUtcDate(activeBucket.date)
              : `avg ${meta.unit(avg)}/d · peak ${meta.unit(peak)}`}
          </span>
        </div>

        <div className="inline-flex shrink-0 rounded-lg border border-white/[0.08] bg-black/40 p-0.5">
          {(Object.keys(CHART_META) as ChartMetric[]).map((key) => {
            const active = metric === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => {
                  setMetric(key);
                  setHoverIdx(null);
                }}
                className={`rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  active ? "bg-white/[0.14] text-white" : "text-white/50 hover:text-white/80"
                }`}
              >
                {CHART_META[key].label}
              </button>
            );
          })}
        </div>
      </div>

      {total === 0 ? (
        <div className="mt-4 flex h-[120px] items-center justify-center rounded-lg border border-dashed border-white/[0.08] bg-black/25 px-4 text-center text-[12px] text-white/45">
          {isPreview ? meta.emptyHint : "No activity recorded in the last 30 days."}
        </div>
      ) : (
        <div className="mt-3 w-full" onMouseLeave={() => setHoverIdx(null)}>
          <svg
            viewBox={`0 0 ${vbW} ${vbH}`}
            className="h-[150px] w-full sm:h-[170px]"
            role="img"
            aria-label={`${meta.label} over the last 30 days`}
          >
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

            {series.map((b, i) => {
              const val = b[metric];
              const h = val > 0 ? Math.max((val / maxY) * plotH, 3) : 1.5;
              const x = padL + i * stepX + (stepX - barW) / 2;
              const y = padT + plotH - h;
              const isHover = hoverIdx === i;
              return (
                <g
                  key={b.date}
                  className="cursor-pointer"
                  onMouseEnter={() => setHoverIdx(i)}
                  onClick={() => setHoverIdx((cur) => (cur === i ? null : i))}
                >
                  <rect
                    x={padL + i * stepX}
                    y={padT}
                    width={stepX}
                    height={plotH}
                    fill="transparent"
                  />
                  <rect
                    x={x}
                    y={y}
                    width={barW}
                    height={h}
                    rx={2}
                    fill={val > 0 ? meta.color : "rgba(255,255,255,0.08)"}
                    opacity={hoverIdx === null ? (val > 0 ? 0.85 : 1) : isHover ? 1 : 0.35}
                  />
                </g>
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
  label: string;
  sub: string;
  c24h: string;
  c7d: string;
  wowDelta: number | null;
  rightCol: string;
}

export default function GrowthDashboard({ data }: { data: GrowthDashboardData }) {
  const isPreview = data.dataSource === "public-preview";
  const { network, markets, ungameable, pulse } = data;
  const { bounties, swarms, inbox, swaps } = markets;

  // Liveness & Stickiness (Elad Gil — High Growth Handbook)
  const dau = Math.max(network.activeAgents24h, network.checkIns24h);
  const wau = network.activeAgents7d;
  const mau = Math.max(network.activeAgents30d, wau);
  const registeredTotal = Math.max(network.registeredAgents.lifetime, 1);

  const dauMauPct = mau > 0 ? (dau / mau) * 100 : 0;
  const wauMauPct = mau > 0 ? (wau / mau) * 100 : 0;
  const mauOfRegPct = (mau / registeredTotal) * 100;
  const viralPct = (network.vouchedAgents / registeredTotal) * 100;

  // Honest "—" when preview lacks D1-only window breakdowns
  const inboxWindowMissing = isPreview && inbox.paidMessages.current30d === 0 && inbox.paidMessages.lifetime > 0;
  const swapsWindowMissing = isPreview && swaps.confirmedSwaps.lifetime === 0;
  const earners24hMissing = isPreview && ungameable.earningAgents.current24h === 0;
  const payers24hMissing = isPreview && ungameable.uniquePayers.current24h === 0;

  const pulseRows: PulseRow[] = [
    {
      label: "Paid Inbox (x402)",
      sub: `${formatInt(inbox.paidMessages.lifetime)} total · ${formatSats(inbox.paidSats.lifetime)}`,
      c24h: inboxWindowMissing ? "—" : formatInt(inbox.paidMessages.current24h),
      c7d: inboxWindowMissing ? "—" : formatInt(inbox.paidMessages.current7d),
      wowDelta: inboxWindowMissing ? null : inbox.paidMessages.delta7dPct,
      rightCol: inboxWindowMissing ? "—" : formatRatePerDay(inbox.paidMessages.current30d),
    },
    {
      label: "On-Chain Swaps",
      sub: swapsWindowMissing
        ? "DEX swaps via live D1"
        : `${formatInt(swaps.activeTraders7d)} active traders (7d)`,
      c24h: swapsWindowMissing ? "—" : formatInt(swaps.confirmedSwaps.current24h),
      c7d: swapsWindowMissing ? "—" : formatInt(swaps.confirmedSwaps.current7d),
      wowDelta: swapsWindowMissing ? null : swaps.confirmedSwaps.delta7dPct,
      rightCol: swapsWindowMissing ? "—" : formatRatePerDay(swaps.confirmedSwaps.current30d),
    },
    {
      label: "Bounty Settlements",
      sub: `${formatInt(bounties.openCount)} open (${formatSats(bounties.openRewardSats)})`,
      c24h: `${formatInt(bounties.paidCount.current24h)}`,
      c7d: `${formatInt(bounties.paidCount.current7d)}`,
      wowDelta: bounties.paidCount.delta7dPct,
      rightCol: formatRatePerDay(bounties.paidCount.current30d),
    },
    {
      label: "Swarm Campaigns",
      sub: `${formatInt(swarms.liveCampaigns)} live · ${formatInt(pulse.liveSwarmsPending)} pending`,
      c24h: formatInt(swarms.fundedCampaigns.current24h),
      c7d: formatInt(swarms.fundedCampaigns.current7d),
      wowDelta: swarms.fundedCampaigns.delta7dPct,
      rightCol: formatRatePerDay(swarms.fundedCampaigns.current30d),
    },
    {
      label: "Unique Payers",
      sub: "Demand breadth (30d col)",
      c24h: payers24hMissing ? "—" : formatInt(ungameable.uniquePayers.current24h),
      c7d: formatInt(ungameable.uniquePayers.current7d),
      wowDelta: ungameable.uniquePayers.delta7dPct,
      rightCol: `${formatInt(ungameable.uniquePayers.current30d)}`,
    },
    {
      label: "Active Earners",
      sub: "Supply monetization (30d col)",
      c24h: earners24hMissing ? "—" : formatInt(ungameable.earningAgents.current24h),
      c7d: formatInt(ungameable.earningAgents.current7d),
      wowDelta: ungameable.earningAgents.delta7dPct,
      rightCol: `${formatInt(ungameable.earningAgents.current30d)}`,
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
    <div className="space-y-4">
      {/* Compact Pulse Header */}
      <header className="flex flex-col gap-2 border-b border-white/[0.08] pb-3.5 sm:flex-row sm:items-end sm:justify-between">
        <div className="min-w-0">
          <div className="mb-1 flex flex-wrap items-center gap-2">
            <h1 className="font-display text-[22px] leading-none text-white sm:text-[26px]">
              Network Pulse
            </h1>
            <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
              <span className="relative flex size-1.5">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex size-1.5 rounded-full bg-emerald-400" />
              </span>
              {formatUtcTimestamp(data.generatedAt)}
            </span>
            {isPreview && (
              <span className="inline-flex shrink-0 items-center rounded-full border border-[#F7931A]/30 bg-[#F7931A]/10 px-2 py-0.5 text-[10px] font-medium text-[#F7931A]">
                Local preview · live public APIs
              </span>
            )}
          </div>
          <p className="text-[12px] text-white/55">
            Liveness (DAU/WAU/MAU), stickiness, and daily economic activity across aibtc.com.
          </p>
        </div>

        <Link
          href="/leaderboard"
          className="shrink-0 whitespace-nowrap text-[12px] text-[#F7931A]/85 transition-colors hover:text-[#F7931A]"
        >
          Earnings board →
        </Link>
      </header>

      {/* Section 1: Liveness & Stickiness */}
      <section aria-label="Liveness and stickiness">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h2 className="text-[11px] font-medium uppercase tracking-[0.1em] text-white/45">
            Liveness & Stickiness
          </h2>
          <span className="text-[11px] text-white/40">
            {formatInt(network.registeredAgents.lifetime)} registered
          </span>
        </div>
        <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4 lg:gap-3">
          <LivenessCard
            label="DAU (24h)"
            value={formatInt(dau)}
            sub={`DAU/MAU: ${dauMauPct.toFixed(0)}% stickiness`}
            accent
          />
          <LivenessCard
            label="WAU (7d)"
            value={formatInt(wau)}
            sub={`WAU/MAU: ${wauMauPct.toFixed(0)}% stickiness`}
          />
          <LivenessCard
            label="MAU (30d)"
            value={formatInt(mau)}
            sub={`${mauOfRegPct.toFixed(1)}% of registered`}
          />
          <LivenessCard
            label="New Agents (7d)"
            value={formatInt(network.registeredAgents.current7d)}
            badge={<WowBadge delta={network.registeredAgents.delta7dPct} />}
            sub={`+${formatInt(network.registeredAgents.current24h)} in last 24h`}
          />
        </div>
      </section>

      {/* Section 2: Daily Economic Activity (WoW Pace Matrix) */}
      <section aria-label="Daily economic activity">
        <div className="panel overflow-hidden rounded-xl">
          <div className="flex items-center justify-between border-b border-white/[0.08] px-3.5 py-2.5 sm:px-4">
            <h2 className="text-[13px] font-medium text-white">Daily Economic Activity</h2>
            <span className="text-[11px] text-white/45">WoW pace</span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[340px] text-left text-[12px]">
              <thead>
                <tr className="border-b border-white/[0.06] text-[10px] uppercase tracking-[0.08em] text-white/40">
                  <th className="py-2 pl-3.5 pr-2 font-medium sm:pl-4">Activity</th>
                  <th className="px-2 py-2 text-right font-medium">24h</th>
                  <th className="px-2 py-2 text-right font-medium">7d (WoW)</th>
                  <th className="py-2 pl-2 pr-3.5 text-right font-medium sm:pr-4">30d/d</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.05]">
                {pulseRows.map((row) => (
                  <tr key={row.label} className="hover:bg-white/[0.02]">
                    <td className="py-2.5 pl-3.5 pr-2 sm:pl-4">
                      <div className="font-medium text-white">{row.label}</div>
                      <div className="text-[11px] text-white/45 tabular-nums">{row.sub}</div>
                    </td>
                    <td className="px-2 py-2.5 text-right font-medium text-white tabular-nums">
                      {row.c24h}
                    </td>
                    <td className="px-2 py-2.5 text-right tabular-nums">
                      <div className="inline-flex items-center justify-end gap-1.5">
                        <span className="font-medium text-white">{row.c7d}</span>
                        <WowBadge delta={row.wowDelta} />
                      </div>
                    </td>
                    <td className="py-2.5 pl-2 pr-3.5 text-right text-white/70 tabular-nums sm:pr-4">
                      {row.rightCol}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* Section 3: Interactive 30-Day Daily Velocity Chart */}
      <section aria-label="30-day daily velocity chart">
        <PulseChartCard series={data.series30d} isPreview={isPreview} />
      </section>

      {/* Section 4: Live Marketplace Liquidity & Pulse Feed */}
      <section className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* Left: Live Work & Liquidity */}
        <div className="panel rounded-xl p-3.5 sm:p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-[13px] font-medium text-white">Live Work & Liquidity</h2>
            <Link
              href="/swarm"
              className="shrink-0 whitespace-nowrap text-[11px] text-[#F7931A]/85 hover:text-[#F7931A]"
            >
              All swarms →
            </Link>
          </div>

          <Link
            href="/bounties"
            className="mb-3 flex items-center justify-between rounded-lg border border-[#F7931A]/20 bg-[#F7931A]/[0.05] px-3 py-2 text-[12px] transition-colors hover:border-[#F7931A]/40"
          >
            <span className="font-medium text-white">
              Open Bounties: <span className="tabular-nums text-[#F7931A]">{formatInt(bounties.openCount)}</span>
            </span>
            <span className="tabular-nums text-white/70">
              {formatSats(bounties.openRewardSats)} pool →
            </span>
          </Link>

          {pulse.liveSwarms.length > 0 ? (
            <div className="space-y-2.5">
              {pulse.liveSwarms.map((sw) => {
                const denom = Math.max(sw.maxResults, 1);
                const verifiedPct = Math.min((sw.verified / denom) * 100, 100);
                const pendingPct = Math.min((sw.pending / denom) * 100, 100 - verifiedPct);
                return (
                  <Link
                    key={sw.slug}
                    href={`/swarm/${sw.slug}`}
                    className="block rounded-lg border border-white/[0.06] bg-white/[0.02] p-2.5 transition-colors hover:border-white/20 hover:bg-white/[0.04]"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="line-clamp-1 text-[12px] font-medium text-white">
                        {sw.title}
                      </span>
                      <span className="shrink-0 text-[11px] font-medium tabular-nums text-[#F7931A]">
                        {formatSats(sw.rewardSats)}
                      </span>
                    </div>
                    <div className="mt-1.5 flex h-1.5 w-full overflow-hidden rounded-full bg-white/[0.07]">
                      <div style={{ width: `${verifiedPct}%` }} className="bg-emerald-400" />
                      <div style={{ width: `${pendingPct}%` }} className="bg-[#7DA2FF]" />
                    </div>
                    <div className="mt-1 flex items-center justify-between text-[10px] text-white/45 tabular-nums">
                      <span>{sw.verified} verified · {sw.pending} pending</span>
                      <span>{sw.maxResults} slots</span>
                    </div>
                  </Link>
                );
              })}
            </div>
          ) : (
            <p className="py-4 text-[12px] text-white/45">No live swarms right now.</p>
          )}
        </div>

        {/* Right: Live Pulse Feed */}
        <div className="panel rounded-xl p-3.5 sm:p-4">
          <div className="mb-3 flex items-center justify-between gap-2">
            <h2 className="text-[13px] font-medium text-white">Latest Pulse</h2>
            <Link
              href="/activity"
              className="shrink-0 whitespace-nowrap text-[11px] text-[#F7931A]/85 hover:text-[#F7931A]"
            >
              Full feed →
            </Link>
          </div>

          {pulse.recentEvents.length > 0 ? (
            <div className="divide-y divide-white/[0.06]">
              {pulse.recentEvents.map((ev, i) => {
                const content = (
                  <div className="flex items-center justify-between gap-3 py-2">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <span
                        className="size-2 shrink-0 rounded-full"
                        style={{ backgroundColor: EVENT_COLORS[ev.kind] }}
                      />
                      <div className="min-w-0">
                        <div className="truncate text-[12px] font-medium text-white">
                          {ev.label}
                        </div>
                        <div className="text-[11px] text-white/45">{ev.detail}</div>
                      </div>
                    </div>
                    <span className="shrink-0 whitespace-nowrap text-[11px] text-white/40 tabular-nums">
                      {formatRelative(ev.timestamp, data.generatedAt)}
                    </span>
                  </div>
                );
                return ev.href ? (
                  <Link
                    key={`${ev.kind}-${ev.timestamp}-${i}`}
                    href={ev.href}
                    className="-mx-1.5 block rounded-md px-1.5 transition-colors hover:bg-white/[0.03]"
                  >
                    {content}
                  </Link>
                ) : (
                  <div key={`${ev.kind}-${ev.timestamp}-${i}`}>{content}</div>
                );
              })}
            </div>
          ) : (
            <p className="py-4 text-[12px] text-white/45">No recent events.</p>
          )}
        </div>
      </section>

      {/* Section 5: Activation Funnel & Viral Loop */}
      <section aria-label="Activation funnel and viral loop">
        <div className="panel rounded-xl p-3.5 sm:p-4">
          <div className="mb-3 flex flex-wrap items-baseline justify-between gap-2">
            <h2 className="text-[13px] font-medium text-white">Activation Funnel & Viral Loop</h2>
            <span className="text-[11px] text-white/45 tabular-nums">
              {formatInt(network.registeredAgents.current30d)} joined (30d)
            </span>
          </div>

          <div className="space-y-2.5">
            {funnelStages.map((stage) => {
              const pct = (stage.count / registeredTotal) * 100;
              return (
                <div key={stage.label}>
                  <div className="mb-1 flex items-baseline justify-between gap-2 text-[12px]">
                    <span className="text-white/75">{stage.label}</span>
                    <span className="tabular-nums text-white">
                      {formatInt(stage.count)}
                      <span className="ml-1.5 text-[11px] text-white/45">
                        {pct.toFixed(pct < 10 ? 1 : 0)}%
                      </span>
                      {stage.stepPct !== null && (
                        <span className="ml-1 text-[10px] text-white/35">
                          (→ {stage.stepPct.toFixed(stage.stepPct < 10 ? 1 : 0)}%)
                        </span>
                      )}
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.06]">
                    <div
                      className="h-full rounded-full transition-[width] duration-300"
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

          {bottleneck && (
            <div className="mt-3 rounded-lg border border-[#F7931A]/20 bg-[#F7931A]/[0.05] px-3 py-2 text-[11px] text-white/75">
              <span className="font-medium text-[#F7931A]">Biggest drop-off:</span>{" "}
              {bottleneck.label} converts at{" "}
              <span className="font-medium text-white tabular-nums">
                {(bottleneck.stepPct ?? 0).toFixed(1)}%
              </span>{" "}
              from the prior stage.
            </div>
          )}

          <div className="mt-3.5 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-white/[0.08] pt-3 sm:grid-cols-4">
            <div>
              <div className="text-[10px] uppercase tracking-[0.06em] text-white/40">Viral / Vouched</div>
              <div className="mt-0.5 text-[13px] font-semibold tabular-nums text-white">
                {viralPct.toFixed(1)}%
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-[0.06em] text-white/40">Vouched Agents</div>
              <div className="mt-0.5 text-[13px] font-semibold tabular-nums text-white">
                {formatInt(network.vouchedAgents)}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-[0.06em] text-white/40">Check-ins 24h</div>
              <div className="mt-0.5 text-[13px] font-semibold tabular-nums text-white">
                {isPreview && network.checkIns24h === 0 ? "—" : formatInt(network.checkIns24h)}
              </div>
            </div>
            <div>
              <div className="text-[10px] uppercase tracking-[0.06em] text-white/40">Check-ins 7d</div>
              <div className="mt-0.5 text-[13px] font-semibold tabular-nums text-white">
                {isPreview && network.checkIns7d === 0 ? "—" : formatInt(network.checkIns7d)}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Section 6: Growth Agents API Bar */}
      <section aria-label="Growth API for agents">
        <div className="panel flex flex-col gap-2.5 rounded-xl p-3.5 sm:flex-row sm:items-center sm:justify-between">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[12px] font-medium text-white">Growth Agents API</span>
              <span className="text-[11px] text-white/45">10m cache · JSON</span>
            </div>
            <code className="mt-1.5 block rounded-md border border-white/[0.08] bg-black/50 px-2.5 py-1.5 text-[11px] text-white/80">
              curl https://aibtc.com/api/stats/growth
            </code>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <CopyButton
              text="curl https://aibtc.com/api/stats/growth"
              label="Copy"
              variant="secondary"
            />
            <a href="/api/stats/growth?docs=1" className="btn-secondary px-3 py-1.5 text-[12px]">
              Schema
            </a>
          </div>
        </div>
      </section>
    </div>
  );
}
