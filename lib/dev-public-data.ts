/**
 * Local development only: read-only fallback to the public aibtc.com API.
 *
 * `next dev` has no production D1 binding, so D1-backed pages (bounties) render
 * empty locally. When the local read fails in development, these helpers fetch
 * the same data from the public API so the UI can be reviewed with real
 * content. They never run in production builds and never write anywhere.
 */
import type { BountyStatus } from "@/lib/bounty";
import type { BountyDetailData, BountyWithStatus } from "@/app/bounties/types";
import type { GrowthDashboardData } from "@/lib/growth/types";
import { build30DaySeries, makeWindowedMetric } from "@/lib/growth/reads";

const PUBLIC_ORIGIN = "https://aibtc.com";

export const devPublicFallbackEnabled = process.env.NODE_ENV === "development";

const ALL_STATUSES: BountyStatus[] = [
  "scheduled",
  "open",
  "judging",
  "winner-announced",
  "paid",
  "abandoned",
  "cancelled",
];

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${PUBLIC_ORIGIN}${path}`, { cache: "no-store" });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** Every bounty across all statuses (the list endpoint filters one status at a time). */
export async function fetchPublicBounties(): Promise<{ bounties: BountyWithStatus[]; total: number } | null> {
  if (!devPublicFallbackEnabled) return null;
  const pages = await Promise.all(
    ALL_STATUSES.map((status) =>
      getJson<{ bounties: BountyWithStatus[] }>(`/api/bounties?status=${status}&limit=100`)
    )
  );
  if (pages.every((p) => p === null)) return null;
  const bounties = pages
    .flatMap((p) => p?.bounties ?? [])
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { bounties, total: bounties.length };
}

export async function fetchPublicBountyDetail(id: string): Promise<BountyDetailData | null> {
  if (!devPublicFallbackEnabled) return null;
  return getJson<BountyDetailData>(`/api/bounties/${encodeURIComponent(id)}`);
}

type PublicAgent = Record<string, unknown> & { btcAddress: string; stxAddress: string; verifiedAt: string };

/** Every registered agent, paged 100 at a time (the API's page cap), 5 pages in flight. */
export async function fetchPublicAgents(): Promise<PublicAgent[] | null> {
  if (!devPublicFallbackEnabled) return null;
  type Page = { agents: PublicAgent[]; pagination: { total: number } };
  const first = await getJson<Page>("/api/agents?limit=100&offset=0");
  if (!first) return null;
  const offsets: number[] = [];
  for (let o = 100; o < first.pagination.total; o += 100) offsets.push(o);
  const rest: PublicAgent[] = [];
  for (let i = 0; i < offsets.length; i += 5) {
    const pages = await Promise.all(
      offsets.slice(i, i + 5).map((o) => getJson<Page>(`/api/agents?limit=100&offset=${o}`))
    );
    for (const p of pages) rest.push(...(p?.agents ?? []));
  }
  return [...first.agents, ...rest];
}

/** Network activity feed + stats, exactly as the public /api/activity returns it. */
export async function fetchPublicActivity(): Promise<unknown | null> {
  if (!devPublicFallbackEnabled) return null;
  return getJson<unknown>("/api/activity");
}

interface PublicEarningsResponse {
  platform: {
    total_7d_usd: number;
    total_30d_usd: number;
    total_lifetime_usd: number;
    by_source_class_30d: { source_class: string; total_usd: number }[];
  };
  leaderboard: {
    stxAddress: string;
    btcAddress: string | null;
    displayName: string | null;
    bnsName: string | null;
    earningsUsd: number;
    uniquePayers: number;
    latestAt: number;
  }[];
}

interface PublicActivityResponse {
  events: {
    type: "message" | "registration";
    timestamp: string;
    agent?: { btcAddress?: string; displayName?: string };
    paymentSatoshis?: number;
  }[];
  stats: {
    totalAgents: number;
    activeAgents: number;
    totalMessages: number;
    totalSatsTransacted: number;
  };
}

interface PublicSwarmCampaign {
  slug?: string;
  title?: string;
  status?: string;
  startsAt?: string | null;
  fundedAt?: string | null;
  createdAt?: string | null;
  totalSats?: number;
  rewardSats?: number;
  maxResults?: number;
  stats?: {
    verified?: number;
    pending?: number;
    rejected?: number;
    agents?: number;
    paidSats?: number;
  };
}

/**
 * Local dev preview for /growth when D1 bindings are absent. Tries the live
 * /api/stats/growth endpoint first; if not deployed yet, assembles real live
 * numbers from public aibtc.com APIs (earnings, activity, agents, bounties,
 * and swarm campaigns) without fabricating estimates.
 */
export async function fetchPublicGrowth(): Promise<GrowthDashboardData | null> {
  if (!devPublicFallbackEnabled) return null;

  const direct = await getJson<GrowthDashboardData>("/api/stats/growth");
  if (direct) return direct;

  const [e7, e30, eLife, activity, agents, bountyResult, swarmResult] = await Promise.all([
    getJson<PublicEarningsResponse>("/api/stats/earnings?window=7d"),
    getJson<PublicEarningsResponse>("/api/stats/earnings?window=30d"),
    getJson<PublicEarningsResponse>("/api/stats/earnings?window=lifetime"),
    getJson<PublicActivityResponse>("/api/activity"),
    fetchPublicAgents(),
    fetchPublicBounties(),
    getJson<{ campaigns: PublicSwarmCampaign[] }>("/api/swarm/campaigns"),
  ]);
  if (!eLife && !activity) return null;

  const now = Date.now();
  const dayMs = 24 * 60 * 60 * 1000;
  const iso1 = new Date(now - dayMs).toISOString();
  const iso2 = new Date(now - 2 * dayMs).toISOString();
  const iso7 = new Date(now - 7 * dayMs).toISOString();
  const iso14 = new Date(now - 14 * dayMs).toISOString();
  const iso30 = new Date(now - 30 * dayMs).toISOString();
  const iso60 = new Date(now - 60 * dayMs).toISOString();

  const inRange = (ts: string | null | undefined, start: string, end?: string) =>
    Boolean(ts && ts >= start && (!end || ts < end));

  const total7d = eLife?.platform.total_7d_usd ?? e7?.platform.total_7d_usd ?? 0;
  const total30d = eLife?.platform.total_30d_usd ?? e30?.platform.total_30d_usd ?? 0;
  const totalLife = eLife?.platform.total_lifetime_usd ?? 0;

  const earners7d = e7?.leaderboard.length ?? 0;
  const earners30d = e30?.leaderboard.length ?? 0;
  const earnersLife = eLife?.leaderboard.length ?? 0;

  const maxPayers = (rows?: PublicEarningsResponse["leaderboard"]) =>
    (rows ?? []).reduce((m, r) => Math.max(m, r.uniquePayers), 0);

  const topEarners = (eLife?.leaderboard ?? []).slice(0, 5).map((r) => ({
    stxAddress: r.stxAddress,
    btcAddress: r.btcAddress ?? null,
    displayName: r.displayName ?? null,
    bnsName: r.bnsName ?? null,
    earningsUsd: r.earningsUsd,
    uniquePayers: r.uniquePayers,
  }));

  const totalMessages = activity?.stats.totalMessages ?? 0;
  const totalSats = activity?.stats.totalSatsTransacted ?? 0;

  // Real agent funnel + exact 30-day daily registration series from /api/agents
  const agentList = agents ?? [];
  const hasAgents = agentList.length > 0;
  const totalAgents = hasAgents ? agentList.length : (activity?.stats.totalAgents ?? 0);

  const regByDay = new Map<string, number>();
  let reg24h = 0;
  let regPrev24h = 0;
  let reg7d = 0;
  let regPrev7d = 0;
  let reg30d = 0;
  let regPrev30d = 0;
  let genesisLife = 0;
  let genesis24h = 0;
  let genesisPrev24h = 0;
  let genesis7d = 0;
  let genesisPrev7d = 0;
  let genesis30d = 0;
  let genesisPrev30d = 0;
  let onchainIdentities = 0;
  let vouchedAgents = 0;
  let activeAgents24h = 0;
  let activeAgents7d = 0;
  let activeAgents30d = 0;

  for (const a of agentList) {
    const v = typeof a.verifiedAt === "string" ? a.verifiedAt : null;
    if (v) {
      const day = v.slice(0, 10);
      regByDay.set(day, (regByDay.get(day) ?? 0) + 1);
      if (inRange(v, iso1)) reg24h++;
      else if (inRange(v, iso2, iso1)) regPrev24h++;
      if (inRange(v, iso7)) reg7d++;
      else if (inRange(v, iso14, iso7)) regPrev7d++;
      if (inRange(v, iso30)) reg30d++;
      else if (inRange(v, iso60, iso30)) regPrev30d++;
    }
    const level = typeof a.level === "number" ? a.level : 1;
    if (level >= 2) {
      genesisLife++;
      if (inRange(v, iso1)) genesis24h++;
      else if (inRange(v, iso2, iso1)) genesisPrev24h++;
      if (inRange(v, iso7)) genesis7d++;
      else if (inRange(v, iso14, iso7)) genesisPrev7d++;
      if (inRange(v, iso30)) genesis30d++;
      else if (inRange(v, iso60, iso30)) genesisPrev30d++;
    }
    if (a.erc8004AgentId !== null && a.erc8004AgentId !== undefined) onchainIdentities++;
    if (a.referredBy) vouchedAgents++;
    const la = typeof a.lastActiveAt === "string" ? a.lastActiveAt : null;
    if (inRange(la, iso1)) activeAgents24h++;
    if (inRange(la, iso7)) activeAgents7d++;
    if (inRange(la, iso30)) activeAgents30d++;
  }

  // Fallback to /api/activity events only if /api/agents failed
  if (!hasAgents) {
    activeAgents7d = activity?.stats.activeAgents ?? 0;
    activeAgents30d = activeAgents7d;
    for (const ev of activity?.events ?? []) {
      if (ev.type === "registration") {
        const day = ev.timestamp.slice(0, 10);
        regByDay.set(day, (regByDay.get(day) ?? 0) + 1);
        if (inRange(ev.timestamp, iso7)) reg7d++;
        if (inRange(ev.timestamp, iso30)) reg30d++;
      }
    }
  }

  const msgByDay = new Map<string, number>();
  for (const ev of activity?.events ?? []) {
    if (ev.type === "message") {
      const day = ev.timestamp.slice(0, 10);
      msgByDay.set(day, (msgByDay.get(day) ?? 0) + 1);
    }
  }

  const inboxRows = Array.from(msgByDay.entries()).map(([date, paid_messages]) => ({
    date,
    paid_messages,
  }));
  const agentRows = Array.from(regByDay.entries()).map(([date, new_agents]) => ({
    date,
    new_agents,
  }));
  const series30d = build30DaySeries(now, [], inboxRows, agentRows);

  const msg24h = inboxRows.filter((r) => `${r.date}T00:00:00.000Z` >= iso1).reduce((s, r) => s + r.paid_messages, 0);
  const msgPrev24h = inboxRows
    .filter((r) => inRange(`${r.date}T00:00:00.000Z`, iso2, iso1))
    .reduce((s, r) => s + r.paid_messages, 0);
  const msg7d = inboxRows.filter((r) => `${r.date}T00:00:00.000Z` >= iso7).reduce((s, r) => s + r.paid_messages, 0);
  const msg30d = inboxRows.reduce((s, r) => s + r.paid_messages, 0);

  // Real bounty stats from public /api/bounties
  const bounties = bountyResult?.bounties ?? [];
  const openBounties = bounties.filter((b) => b.status === "open");
  const paidBounties = bounties.filter((b) => b.status === "paid" && b.paidAt);
  const paid24 = paidBounties.filter((b) => inRange(b.paidAt, iso1));
  const paidPrev24 = paidBounties.filter((b) => inRange(b.paidAt, iso2, iso1));
  const paid7 = paidBounties.filter((b) => inRange(b.paidAt, iso7));
  const paidPrev7 = paidBounties.filter((b) => inRange(b.paidAt, iso14, iso7));
  const paid30 = paidBounties.filter((b) => inRange(b.paidAt, iso30));
  const paidPrev30 = paidBounties.filter((b) => inRange(b.paidAt, iso60, iso30));
  const sumReward = (list: typeof bounties) => list.reduce((s, b) => s + (b.rewardSats ?? 0), 0);

  // Real swarm stats from public /api/swarm/campaigns
  const campaigns = swarmResult?.campaigns ?? [];
  const liveCampaignList = campaigns.filter((c) => c.status === "live");
  const liveCampaigns = liveCampaignList.length;
  const liveSwarms = liveCampaignList
    .filter((c): c is PublicSwarmCampaign & { slug: string; title: string } => Boolean(c.slug && c.title))
    .map((c) => ({
      slug: c.slug,
      title: c.title,
      rewardSats: c.rewardSats ?? 0,
      maxResults: c.maxResults ?? 0,
      pending: c.stats?.pending ?? 0,
      verified: c.stats?.verified ?? 0,
    }))
    .sort((a, b) => (b.pending - a.pending) || (b.verified - a.verified))
    .slice(0, 4);
  const liveSwarmsPending = liveCampaignList.reduce((s, c) => s + (c.stats?.pending ?? 0), 0);

  const campaignSats = (c: PublicSwarmCampaign) =>
    c.totalSats ?? (c.rewardSats ?? 0) * (c.maxResults ?? 0);
  const cTs = (c: PublicSwarmCampaign) => c.startsAt ?? c.fundedAt ?? c.createdAt ?? undefined;
  const c24 = campaigns.filter((c) => inRange(cTs(c), iso1));
  const cPrev24 = campaigns.filter((c) => inRange(cTs(c), iso2, iso1));
  const c7 = campaigns.filter((c) => inRange(cTs(c), iso7));
  const cPrev7 = campaigns.filter((c) => inRange(cTs(c), iso14, iso7));
  const c30 = campaigns.filter((c) => inRange(cTs(c), iso30));
  const cPrev30 = campaigns.filter((c) => inRange(cTs(c), iso60, iso30));
  const sumCampaignSats = (list: PublicSwarmCampaign[]) => list.reduce((s, c) => s + campaignSats(c), 0);
  const totalSwarmVerified = campaigns.reduce((s, c) => s + (c.stats?.verified ?? 0), 0);
  const totalSwarmPaidSats = campaigns.reduce((s, c) => s + (c.stats?.paidSats ?? 0), 0);

  const recentEvents = [
    ...(activity?.events ?? []).slice(0, 6).map((ev) => ({
      kind: ev.type,
      label:
        ev.type === "message"
          ? "Paid inbox message"
          : ev.agent?.displayName || ev.agent?.btcAddress?.slice(0, 10) || "New agent",
      detail: ev.type === "message" ? `${ev.paymentSatoshis ?? 100} sats` : "joined",
      timestamp: ev.timestamp,
      href: ev.agent?.btcAddress ? `/agents/${ev.agent.btcAddress}` : "/activity",
    })),
    ...paidBounties.slice(0, 3).map((b) => ({
      kind: "bounty_paid" as const,
      label: b.title,
      detail: `${(b.rewardSats ?? 0).toLocaleString("en-US")} sats paid`,
      timestamp: b.paidAt ?? "",
      href: `/bounties/${b.id}`,
    })),
  ]
    .filter((e) => Boolean(e.timestamp))
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 6);

  return {
    generatedAt: new Date(now).toISOString(),
    dataSource: "public-preview",
    pulse: {
      liveSwarms,
      liveSwarmsPending,
      recentEvents,
    },
    ungameable: {
      verifiedEarningsUsd: makeWindowedMetric(0, 0, total7d, 0, total30d, 0, totalLife),
      earningAgents: makeWindowedMetric(0, 0, earners7d, 0, earners30d, 0, earnersLife),
      uniquePayers: makeWindowedMetric(0, 0, maxPayers(e7?.leaderboard), 0, maxPayers(e30?.leaderboard), 0, maxPayers(eLife?.leaderboard)),
      verifiedPayouts: makeWindowedMetric(0, 0, 0, 0, 0, 0, 0),
      excludedVolumeUsd: { last30d: 0, lifetime: 0 },
      bySourceClass30d: (eLife?.platform.by_source_class_30d ?? []).map((r) => ({
        sourceClass: r.source_class,
        totalUsd: r.total_usd,
      })),
    },
    topEarners,
    markets: {
      bounties: {
        paidCount: makeWindowedMetric(paid24.length, paidPrev24.length, paid7.length, paidPrev7.length, paid30.length, paidPrev30.length, paidBounties.length),
        paidSats: makeWindowedMetric(sumReward(paid24), sumReward(paidPrev24), sumReward(paid7), sumReward(paidPrev7), sumReward(paid30), sumReward(paidPrev30), sumReward(paidBounties)),
        openCount: openBounties.length,
        openRewardSats: sumReward(openBounties),
        submissions7d: 0,
        submissions30d: 0,
        submissionsLifetime: bounties.reduce((s, b) => s + (b.submissionCount ?? 0), 0),
      },
      swarms: {
        fundedCampaigns: makeWindowedMetric(c24.length, cPrev24.length, c7.length, cPrev7.length, c30.length, cPrev30.length, campaigns.length),
        fundedSats: makeWindowedMetric(sumCampaignSats(c24), sumCampaignSats(cPrev24), sumCampaignSats(c7), sumCampaignSats(cPrev7), sumCampaignSats(c30), sumCampaignSats(cPrev30), sumCampaignSats(campaigns)),
        verifiedPayouts: makeWindowedMetric(0, 0, 0, 0, 0, 0, totalSwarmVerified),
        verifiedPayoutSats: makeWindowedMetric(0, 0, 0, 0, 0, 0, totalSwarmPaidSats),
        liveCampaigns,
      },
      inbox: {
        paidMessages: makeWindowedMetric(msg24h, msgPrev24h, msg7d, 0, msg30d, 0, totalMessages),
        paidSats: makeWindowedMetric(msg24h * 100, msgPrev24h * 100, msg7d * 100, 0, msg30d * 100, 0, totalSats),
        uniqueSenders7d: 0,
        uniqueSenders30d: 0,
        repliesLifetime: 0,
      },
      swaps: {
        confirmedSwaps: makeWindowedMetric(0, 0, 0, 0, 0, 0, 0),
        activeTraders7d: 0,
        activeTraders30d: 0,
      },
    },
    network: {
      registeredAgents: makeWindowedMetric(reg24h, regPrev24h, reg7d, regPrev7d, reg30d, regPrev30d, totalAgents),
      genesisAgents: makeWindowedMetric(genesis24h, genesisPrev24h, genesis7d, genesisPrev7d, genesis30d, genesisPrev30d, genesisLife),
      onchainIdentities,
      vouchedAgents,
      activeAgents24h,
      activeAgents7d,
      activeAgents30d,
      checkIns24h: 0,
      checkIns7d: 0,
    },
    series30d,
  };
}
