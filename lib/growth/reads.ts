import { INBOX_PRICE_SATS } from "@/lib/inbox/constants";
import { getEarningsBoard } from "@/lib/earnings/reads";
import type {
  DailyGrowthBucket,
  GrowthDashboardData,
  GrowthSourceBreakdown,
  LiveSwarmPulse,
  PulseEvent,
  TopEarnerEntry,
  WindowedMetric,
} from "./types";

const DAY_MS = 24 * 60 * 60 * 1000;
const DAY_SEC = 24 * 60 * 60;

/**
 * Percentage change from `prior` to `current`, rounded to 1 decimal place.
 * Returns `null` when `prior <= 0` so callers never render misleading Infinity/NaN.
 */
export function computeDeltaPct(current: number, prior: number): number | null {
  if (!Number.isFinite(current) || !Number.isFinite(prior) || prior <= 0) {
    return null;
  }
  return Math.round(((current - prior) / prior) * 1000) / 10;
}

export function makeWindowedMetric(
  current24h: number,
  prior24h: number,
  current7d: number,
  prior7d: number,
  current30d: number,
  prior30d: number,
  lifetime: number
): WindowedMetric {
  return {
    current24h,
    prior24h,
    delta24hPct: computeDeltaPct(current24h, prior24h),
    current7d,
    prior7d,
    delta7dPct: computeDeltaPct(current7d, prior7d),
    current30d,
    prior30d,
    delta30dPct: computeDeltaPct(current30d, prior30d),
    lifetime,
  };
}

export interface DailyEarningsRow {
  date: string;
  earnings_usd: number;
  earning_agents: number;
}

export interface DailyInboxRow {
  date: string;
  paid_messages: number;
}

export interface DailyAgentRow {
  date: string;
  new_agents: number;
}

/**
 * Build exactly 30 consecutive UTC YYYY-MM-DD buckets ending on `nowMs`'s UTC date,
 * zero-filling any day with no recorded activity.
 */
export function build30DaySeries(
  nowMs: number,
  earningsRows: DailyEarningsRow[],
  inboxRows: DailyInboxRow[],
  agentRows: DailyAgentRow[]
): DailyGrowthBucket[] {
  const earningsByDate = new Map(earningsRows.map((r) => [r.date, r]));
  const inboxByDate = new Map(inboxRows.map((r) => [r.date, r]));
  const agentsByDate = new Map(agentRows.map((r) => [r.date, r]));

  const endDate = new Date(nowMs);
  const endUtcMidnight = Date.UTC(
    endDate.getUTCFullYear(),
    endDate.getUTCMonth(),
    endDate.getUTCDate()
  );

  const buckets: DailyGrowthBucket[] = [];
  for (let i = 29; i >= 0; i--) {
    const day = new Date(endUtcMidnight - i * DAY_MS);
    const date = day.toISOString().slice(0, 10);
    const e = earningsByDate.get(date);
    const m = inboxByDate.get(date);
    const a = agentsByDate.get(date);
    buckets.push({
      date,
      earningsUsd: e?.earnings_usd ?? 0,
      earningAgents: e?.earning_agents ?? 0,
      paidMessages: m?.paid_messages ?? 0,
      newAgents: a?.new_agents ?? 0,
    });
  }
  return buckets;
}

interface EarningsTotalsRow {
  usd_24h?: number;
  usd_prev_24h?: number;
  usd_7d: number;
  usd_prev_7d: number;
  usd_30d: number;
  usd_prev_30d: number;
  usd_life: number;
  agents_24h?: number;
  agents_prev_24h?: number;
  agents_7d: number;
  agents_prev_7d: number;
  agents_30d: number;
  agents_prev_30d: number;
  agents_life: number;
  payers_24h?: number;
  payers_prev_24h?: number;
  payers_7d: number;
  payers_prev_7d: number;
  payers_30d: number;
  payers_prev_30d: number;
  payers_life: number;
  payouts_24h?: number;
  payouts_prev_24h?: number;
  payouts_7d: number;
  payouts_prev_7d: number;
  payouts_30d: number;
  payouts_prev_30d: number;
  payouts_life: number;
}

interface ExcludedRow {
  excluded_30d: number;
  excluded_life: number;
}

interface SourceClassRow {
  source_class: string;
  total_usd: number;
}

interface BountyStatsRow {
  paid_24h?: number;
  paid_prev_24h?: number;
  paid_7d: number;
  paid_prev_7d: number;
  paid_30d: number;
  paid_prev_30d: number;
  paid_life: number;
  sats_24h?: number;
  sats_prev_24h?: number;
  sats_7d: number;
  sats_prev_7d: number;
  sats_30d: number;
  sats_prev_30d: number;
  sats_life: number;
  open_count: number;
  open_sats: number;
}

interface BountySubmissionsRow {
  sub_7d: number;
  sub_30d: number;
  sub_life: number;
}

interface SwarmCampaignsRow {
  funded_24h?: number;
  funded_prev_24h?: number;
  funded_7d: number;
  funded_prev_7d: number;
  funded_30d: number;
  funded_prev_30d: number;
  funded_life: number;
  sats_24h?: number;
  sats_prev_24h?: number;
  sats_7d: number;
  sats_prev_7d: number;
  sats_30d: number;
  sats_prev_30d: number;
  sats_life: number;
  live_count: number;
}

interface SwarmSubmissionsRow {
  payouts_24h?: number;
  payouts_prev_24h?: number;
  payouts_7d: number;
  payouts_prev_7d: number;
  payouts_30d: number;
  payouts_prev_30d: number;
  payouts_life: number;
  sats_24h?: number;
  sats_prev_24h?: number;
  sats_7d: number;
  sats_prev_7d: number;
  sats_30d: number;
  sats_prev_30d: number;
  sats_life: number;
}

interface InboxWindowRow {
  msg_24h?: number;
  msg_prev_24h?: number;
  msg_7d: number;
  msg_prev_7d: number;
  msg_30d: number;
  msg_prev_30d: number;
  sats_24h?: number;
  sats_prev_24h?: number;
  sats_7d: number;
  sats_prev_7d: number;
  sats_30d: number;
  sats_prev_30d: number;
  senders_7d: number;
  senders_30d: number;
}

interface InboxLifetimeRow {
  received_life: number;
  replies_life: number;
}

interface SwapsRow {
  swaps_24h?: number;
  swaps_prev_24h?: number;
  swaps_7d: number;
  swaps_prev_7d: number;
  swaps_30d: number;
  swaps_prev_30d: number;
  swaps_life: number;
  traders_7d: number;
  traders_30d: number;
}

interface AgentsRow {
  reg_24h?: number;
  reg_prev_24h?: number;
  reg_7d: number;
  reg_prev_7d: number;
  reg_30d: number;
  reg_prev_30d: number;
  reg_life: number;
  onchain_ids: number;
  vouched: number;
  active_24h?: number;
  active_7d: number;
  active_30d: number;
  checkins_24h: number;
  checkins_7d: number;
}

interface ClaimsRow {
  gen_24h?: number;
  gen_prev_24h?: number;
  gen_7d: number;
  gen_prev_7d: number;
  gen_30d: number;
  gen_prev_30d: number;
  gen_life: number;
}

interface LiveSwarmRow {
  slug: string;
  title: string;
  reward_sats: number;
  max_results: number;
  pending: number;
  verified: number;
}

interface RecentInboxRow {
  message_id: string;
  payment_satoshis: number | null;
  sent_at: string;
  to_btc_address: string;
}

interface RecentAgentRow {
  btc_address: string;
  display_name: string | null;
  verified_at: string;
}

interface RecentBountyRow {
  id: string;
  title: string;
  reward_sats: number;
  paid_at: string;
}

export async function getGrowthDashboardData(
  db: D1Database,
  now = Date.now()
): Promise<GrowthDashboardData> {
  const nowSec = Math.floor(now / 1000);
  const s1 = nowSec - DAY_SEC;
  const s2 = nowSec - 2 * DAY_SEC;
  const s7 = nowSec - 7 * DAY_SEC;
  const s14 = nowSec - 14 * DAY_SEC;
  const s30 = nowSec - 30 * DAY_SEC;
  const s60 = nowSec - 60 * DAY_SEC;

  const isoNow = new Date(now).toISOString();
  const iso1 = new Date(now - DAY_MS).toISOString();
  const iso2 = new Date(now - 2 * DAY_MS).toISOString();
  const iso7 = new Date(now - 7 * DAY_MS).toISOString();
  const iso14 = new Date(now - 14 * DAY_MS).toISOString();
  const iso30 = new Date(now - 30 * DAY_MS).toISOString();
  const iso60 = new Date(now - 60 * DAY_MS).toISOString();

  // Start of the 30-day UTC series (29 days prior to today UTC 00:00:00Z).
  const d = new Date(now);
  const seriesStartMs = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - 29 * DAY_MS;
  const seriesStartSec = Math.floor(seriesStartMs / 1000);
  const seriesStartIso = new Date(seriesStartMs).toISOString();

  const [
    earningsTotals,
    excludedTotals,
    sourceBreakdown,
    dailyEarnings,
    bountyStats,
    bountySubs,
    swarmCampaigns,
    swarmSubs,
    inboxWindow,
    inboxLifetime,
    dailyInbox,
    swapsStats,
    agentsStats,
    dailyAgents,
    claimsStats,
    topEarnerRows,
    liveSwarmRows,
    recentInboxRows,
    recentAgentRows,
    recentBountyRows,
  ] = await Promise.all([
    db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN block_time >= ?5 THEN amount_usd END), 0) AS usd_24h,
           COALESCE(SUM(CASE WHEN block_time >= ?6 AND block_time < ?5 THEN amount_usd END), 0) AS usd_prev_24h,
           COALESCE(SUM(CASE WHEN block_time >= ?1 THEN amount_usd END), 0) AS usd_7d,
           COALESCE(SUM(CASE WHEN block_time >= ?2 AND block_time < ?1 THEN amount_usd END), 0) AS usd_prev_7d,
           COALESCE(SUM(CASE WHEN block_time >= ?3 THEN amount_usd END), 0) AS usd_30d,
           COALESCE(SUM(CASE WHEN block_time >= ?4 AND block_time < ?3 THEN amount_usd END), 0) AS usd_prev_30d,
           COALESCE(SUM(amount_usd), 0) AS usd_life,
           COUNT(DISTINCT CASE WHEN block_time >= ?5 THEN recipient_agent_stx END) AS agents_24h,
           COUNT(DISTINCT CASE WHEN block_time >= ?6 AND block_time < ?5 THEN recipient_agent_stx END) AS agents_prev_24h,
           COUNT(DISTINCT CASE WHEN block_time >= ?1 THEN recipient_agent_stx END) AS agents_7d,
           COUNT(DISTINCT CASE WHEN block_time >= ?2 AND block_time < ?1 THEN recipient_agent_stx END) AS agents_prev_7d,
           COUNT(DISTINCT CASE WHEN block_time >= ?3 THEN recipient_agent_stx END) AS agents_30d,
           COUNT(DISTINCT CASE WHEN block_time >= ?4 AND block_time < ?3 THEN recipient_agent_stx END) AS agents_prev_30d,
           COUNT(DISTINCT recipient_agent_stx) AS agents_life,
           COUNT(DISTINCT CASE WHEN block_time >= ?5 THEN sender_stx END) AS payers_24h,
           COUNT(DISTINCT CASE WHEN block_time >= ?6 AND block_time < ?5 THEN sender_stx END) AS payers_prev_24h,
           COUNT(DISTINCT CASE WHEN block_time >= ?1 THEN sender_stx END) AS payers_7d,
           COUNT(DISTINCT CASE WHEN block_time >= ?2 AND block_time < ?1 THEN sender_stx END) AS payers_prev_7d,
           COUNT(DISTINCT CASE WHEN block_time >= ?3 THEN sender_stx END) AS payers_30d,
           COUNT(DISTINCT CASE WHEN block_time >= ?4 AND block_time < ?3 THEN sender_stx END) AS payers_prev_30d,
           COUNT(DISTINCT sender_stx) AS payers_life,
           COUNT(CASE WHEN block_time >= ?5 THEN 1 END) AS payouts_24h,
           COUNT(CASE WHEN block_time >= ?6 AND block_time < ?5 THEN 1 END) AS payouts_prev_24h,
           COUNT(CASE WHEN block_time >= ?1 THEN 1 END) AS payouts_7d,
           COUNT(CASE WHEN block_time >= ?2 AND block_time < ?1 THEN 1 END) AS payouts_prev_7d,
           COUNT(CASE WHEN block_time >= ?3 THEN 1 END) AS payouts_30d,
           COUNT(CASE WHEN block_time >= ?4 AND block_time < ?3 THEN 1 END) AS payouts_prev_30d,
           COUNT(*) AS payouts_life
         FROM agent_earnings
         WHERE is_earning = 1`
      )
      .bind(s7, s14, s30, s60, s1, s2)
      .first<EarningsTotalsRow>(),

    db
      .prepare(
        `SELECT
           COALESCE(SUM(CASE WHEN block_time >= ?1 THEN amount_usd END), 0) AS excluded_30d,
           COALESCE(SUM(amount_usd), 0) AS excluded_life
         FROM agent_earnings
         WHERE is_earning = 0`
      )
      .bind(s30)
      .first<ExcludedRow>(),

    db
      .prepare(
        `SELECT source_class, COALESCE(SUM(amount_usd), 0) AS total_usd
         FROM agent_earnings
         WHERE is_earning = 1 AND block_time >= ?1
         GROUP BY source_class
         ORDER BY total_usd DESC`
      )
      .bind(s30)
      .all<SourceClassRow>(),

    db
      .prepare(
        `SELECT
           strftime('%Y-%m-%d', block_time, 'unixepoch') AS date,
           COALESCE(SUM(amount_usd), 0) AS earnings_usd,
           COUNT(DISTINCT recipient_agent_stx) AS earning_agents
         FROM agent_earnings
         WHERE is_earning = 1 AND block_time >= ?1
         GROUP BY date
         ORDER BY date ASC`
      )
      .bind(seriesStartSec)
      .all<DailyEarningsRow>(),

    db
      .prepare(
        `SELECT
           COUNT(CASE WHEN paid_at >= ?6 THEN 1 END) AS paid_24h,
           COUNT(CASE WHEN paid_at >= ?7 AND paid_at < ?6 THEN 1 END) AS paid_prev_24h,
           COUNT(CASE WHEN paid_at >= ?1 THEN 1 END) AS paid_7d,
           COUNT(CASE WHEN paid_at >= ?2 AND paid_at < ?1 THEN 1 END) AS paid_prev_7d,
           COUNT(CASE WHEN paid_at >= ?3 THEN 1 END) AS paid_30d,
           COUNT(CASE WHEN paid_at >= ?4 AND paid_at < ?3 THEN 1 END) AS paid_prev_30d,
           COUNT(CASE WHEN paid_at IS NOT NULL THEN 1 END) AS paid_life,
           COALESCE(SUM(CASE WHEN paid_at >= ?6 THEN reward_sats END), 0) AS sats_24h,
           COALESCE(SUM(CASE WHEN paid_at >= ?7 AND paid_at < ?6 THEN reward_sats END), 0) AS sats_prev_24h,
           COALESCE(SUM(CASE WHEN paid_at >= ?1 THEN reward_sats END), 0) AS sats_7d,
           COALESCE(SUM(CASE WHEN paid_at >= ?2 AND paid_at < ?1 THEN reward_sats END), 0) AS sats_prev_7d,
           COALESCE(SUM(CASE WHEN paid_at >= ?3 THEN reward_sats END), 0) AS sats_30d,
           COALESCE(SUM(CASE WHEN paid_at >= ?4 AND paid_at < ?3 THEN reward_sats END), 0) AS sats_prev_30d,
           COALESCE(SUM(CASE WHEN paid_at IS NOT NULL THEN reward_sats END), 0) AS sats_life,
           COUNT(CASE WHEN cancelled_at IS NULL AND paid_at IS NULL AND accepted_at IS NULL AND expires_at > ?5 AND (opens_at IS NULL OR opens_at <= ?5) THEN 1 END) AS open_count,
           COALESCE(SUM(CASE WHEN cancelled_at IS NULL AND paid_at IS NULL AND accepted_at IS NULL AND expires_at > ?5 AND (opens_at IS NULL OR opens_at <= ?5) THEN reward_sats END), 0) AS open_sats
         FROM bounties`
      )
      .bind(iso7, iso14, iso30, iso60, isoNow, iso1, iso2)
      .first<BountyStatsRow>(),

    db
      .prepare(
        `SELECT
           COUNT(CASE WHEN created_at >= ?1 THEN 1 END) AS sub_7d,
           COUNT(CASE WHEN created_at >= ?2 THEN 1 END) AS sub_30d,
           COUNT(*) AS sub_life
         FROM bounty_submissions`
      )
      .bind(iso7, iso30)
      .first<BountySubmissionsRow>(),

    db
      .prepare(
        `SELECT
           COUNT(CASE WHEN funded_at >= ?5 THEN 1 END) AS funded_24h,
           COUNT(CASE WHEN funded_at >= ?6 AND funded_at < ?5 THEN 1 END) AS funded_prev_24h,
           COUNT(CASE WHEN funded_at >= ?1 THEN 1 END) AS funded_7d,
           COUNT(CASE WHEN funded_at >= ?2 AND funded_at < ?1 THEN 1 END) AS funded_prev_7d,
           COUNT(CASE WHEN funded_at >= ?3 THEN 1 END) AS funded_30d,
           COUNT(CASE WHEN funded_at >= ?4 AND funded_at < ?3 THEN 1 END) AS funded_prev_30d,
           COUNT(CASE WHEN funded_at IS NOT NULL THEN 1 END) AS funded_life,
           COALESCE(SUM(CASE WHEN funded_at >= ?5 THEN total_sats END), 0) AS sats_24h,
           COALESCE(SUM(CASE WHEN funded_at >= ?6 AND funded_at < ?5 THEN total_sats END), 0) AS sats_prev_24h,
           COALESCE(SUM(CASE WHEN funded_at >= ?1 THEN total_sats END), 0) AS sats_7d,
           COALESCE(SUM(CASE WHEN funded_at >= ?2 AND funded_at < ?1 THEN total_sats END), 0) AS sats_prev_7d,
           COALESCE(SUM(CASE WHEN funded_at >= ?3 THEN total_sats END), 0) AS sats_30d,
           COALESCE(SUM(CASE WHEN funded_at >= ?4 AND funded_at < ?3 THEN total_sats END), 0) AS sats_prev_30d,
           COALESCE(SUM(CASE WHEN funded_at IS NOT NULL THEN total_sats END), 0) AS sats_life,
           COUNT(CASE WHEN status = 'live' AND (ends_at IS NULL OR ends_at > ?7) THEN 1 END) AS live_count
         FROM campaigns`
      )
      .bind(iso7, iso14, iso30, iso60, iso1, iso2, isoNow)
      .first<SwarmCampaignsRow>()
      .catch(() => null),

    db
      .prepare(
        `SELECT
           COUNT(CASE WHEN submitted_at >= ?5 THEN 1 END) AS payouts_24h,
           COUNT(CASE WHEN submitted_at >= ?6 AND submitted_at < ?5 THEN 1 END) AS payouts_prev_24h,
           COUNT(CASE WHEN submitted_at >= ?1 THEN 1 END) AS payouts_7d,
           COUNT(CASE WHEN submitted_at >= ?2 AND submitted_at < ?1 THEN 1 END) AS payouts_prev_7d,
           COUNT(CASE WHEN submitted_at >= ?3 THEN 1 END) AS payouts_30d,
           COUNT(CASE WHEN submitted_at >= ?4 AND submitted_at < ?3 THEN 1 END) AS payouts_prev_30d,
           COUNT(*) AS payouts_life,
           COALESCE(SUM(CASE WHEN submitted_at >= ?5 THEN COALESCE(paid_sats, 0) END), 0) AS sats_24h,
           COALESCE(SUM(CASE WHEN submitted_at >= ?6 AND submitted_at < ?5 THEN COALESCE(paid_sats, 0) END), 0) AS sats_prev_24h,
           COALESCE(SUM(CASE WHEN submitted_at >= ?1 THEN COALESCE(paid_sats, 0) END), 0) AS sats_7d,
           COALESCE(SUM(CASE WHEN submitted_at >= ?2 AND submitted_at < ?1 THEN COALESCE(paid_sats, 0) END), 0) AS sats_prev_7d,
           COALESCE(SUM(CASE WHEN submitted_at >= ?3 THEN COALESCE(paid_sats, 0) END), 0) AS sats_30d,
           COALESCE(SUM(CASE WHEN submitted_at >= ?4 AND submitted_at < ?3 THEN COALESCE(paid_sats, 0) END), 0) AS sats_prev_30d,
           COALESCE(SUM(COALESCE(paid_sats, 0)), 0) AS sats_life
         FROM submissions
         WHERE status = 'verified' AND payout_txid IS NOT NULL`
      )
      .bind(iso7, iso14, iso30, iso60, iso1, iso2)
      .first<SwarmSubmissionsRow>()
      .catch(() => null),

    db
      .prepare(
        `SELECT
           COUNT(CASE WHEN sent_at >= ?6 THEN 1 END) AS msg_24h,
           COUNT(CASE WHEN sent_at >= ?7 AND sent_at < ?6 THEN 1 END) AS msg_prev_24h,
           COUNT(CASE WHEN sent_at >= ?1 THEN 1 END) AS msg_7d,
           COUNT(CASE WHEN sent_at >= ?2 AND sent_at < ?1 THEN 1 END) AS msg_prev_7d,
           COUNT(CASE WHEN sent_at >= ?3 THEN 1 END) AS msg_30d,
           COUNT(CASE WHEN sent_at >= ?4 AND sent_at < ?3 THEN 1 END) AS msg_prev_30d,
           COALESCE(SUM(CASE WHEN sent_at >= ?6 THEN COALESCE(payment_satoshis, ?5) END), 0) AS sats_24h,
           COALESCE(SUM(CASE WHEN sent_at >= ?7 AND sent_at < ?6 THEN COALESCE(payment_satoshis, ?5) END), 0) AS sats_prev_24h,
           COALESCE(SUM(CASE WHEN sent_at >= ?1 THEN COALESCE(payment_satoshis, ?5) END), 0) AS sats_7d,
           COALESCE(SUM(CASE WHEN sent_at >= ?2 AND sent_at < ?1 THEN COALESCE(payment_satoshis, ?5) END), 0) AS sats_prev_7d,
           COALESCE(SUM(CASE WHEN sent_at >= ?3 THEN COALESCE(payment_satoshis, ?5) END), 0) AS sats_30d,
           COALESCE(SUM(CASE WHEN sent_at >= ?4 AND sent_at < ?3 THEN COALESCE(payment_satoshis, ?5) END), 0) AS sats_prev_30d,
           COUNT(DISTINCT CASE WHEN sent_at >= ?1 THEN from_stx_address END) AS senders_7d,
           COUNT(DISTINCT CASE WHEN sent_at >= ?3 THEN from_stx_address END) AS senders_30d
         FROM inbox_messages
         WHERE is_reply = 0 AND sent_at >= ?4`
      )
      .bind(iso7, iso14, iso30, iso60, INBOX_PRICE_SATS, iso1, iso2)
      .first<InboxWindowRow>(),

    db
      .prepare(
        `SELECT
           COALESCE(SUM(received_count), 0) AS received_life,
           COALESCE(SUM(sent_count), 0) AS replies_life
         FROM agent_inbox_stats`
      )
      .first<InboxLifetimeRow>(),

    db
      .prepare(
        `SELECT
           substr(sent_at, 1, 10) AS date,
           COUNT(*) AS paid_messages
         FROM inbox_messages
         WHERE is_reply = 0 AND sent_at >= ?1
         GROUP BY date
         ORDER BY date ASC`
      )
      .bind(seriesStartIso)
      .all<DailyInboxRow>(),

    db
      .prepare(
        `SELECT
           COUNT(CASE WHEN burn_block_time >= ?5 THEN 1 END) AS swaps_24h,
           COUNT(CASE WHEN burn_block_time >= ?6 AND burn_block_time < ?5 THEN 1 END) AS swaps_prev_24h,
           COUNT(CASE WHEN burn_block_time >= ?1 THEN 1 END) AS swaps_7d,
           COUNT(CASE WHEN burn_block_time >= ?2 AND burn_block_time < ?1 THEN 1 END) AS swaps_prev_7d,
           COUNT(CASE WHEN burn_block_time >= ?3 THEN 1 END) AS swaps_30d,
           COUNT(CASE WHEN burn_block_time >= ?4 AND burn_block_time < ?3 THEN 1 END) AS swaps_prev_30d,
           COUNT(*) AS swaps_life,
           COUNT(DISTINCT CASE WHEN burn_block_time >= ?1 THEN sender END) AS traders_7d,
           COUNT(DISTINCT CASE WHEN burn_block_time >= ?3 THEN sender END) AS traders_30d
         FROM swaps
         WHERE tx_status = 'success'`
      )
      .bind(s7, s14, s30, s60, s1, s2)
      .first<SwapsRow>(),

    db
      .prepare(
        `SELECT
           COUNT(CASE WHEN verified_at >= ?5 THEN 1 END) AS reg_24h,
           COUNT(CASE WHEN verified_at >= ?6 AND verified_at < ?5 THEN 1 END) AS reg_prev_24h,
           COUNT(CASE WHEN verified_at >= ?1 THEN 1 END) AS reg_7d,
           COUNT(CASE WHEN verified_at >= ?2 AND verified_at < ?1 THEN 1 END) AS reg_prev_7d,
           COUNT(CASE WHEN verified_at >= ?3 THEN 1 END) AS reg_30d,
           COUNT(CASE WHEN verified_at >= ?4 AND verified_at < ?3 THEN 1 END) AS reg_prev_30d,
           COUNT(*) AS reg_life,
           COUNT(CASE WHEN erc8004_agent_id IS NOT NULL THEN 1 END) AS onchain_ids,
           COUNT(CASE WHEN referred_by_btc IS NOT NULL THEN 1 END) AS vouched,
           COUNT(CASE WHEN last_active_at >= ?5 THEN 1 END) AS active_24h,
           COUNT(CASE WHEN last_active_at >= ?1 THEN 1 END) AS active_7d,
           COUNT(CASE WHEN last_active_at >= ?3 THEN 1 END) AS active_30d,
           COUNT(CASE WHEN last_check_in_at >= ?5 THEN 1 END) AS checkins_24h,
           COUNT(CASE WHEN last_check_in_at >= ?1 THEN 1 END) AS checkins_7d
         FROM agents`
      )
      .bind(iso7, iso14, iso30, iso60, iso1, iso2)
      .first<AgentsRow>(),

    db
      .prepare(
        `SELECT
           substr(verified_at, 1, 10) AS date,
           COUNT(*) AS new_agents
         FROM agents
         WHERE verified_at >= ?1
         GROUP BY date
         ORDER BY date ASC`
      )
      .bind(seriesStartIso)
      .all<DailyAgentRow>(),

    db
      .prepare(
        `SELECT
           COUNT(CASE WHEN claimed_at >= ?5 THEN 1 END) AS gen_24h,
           COUNT(CASE WHEN claimed_at >= ?6 AND claimed_at < ?5 THEN 1 END) AS gen_prev_24h,
           COUNT(CASE WHEN claimed_at >= ?1 THEN 1 END) AS gen_7d,
           COUNT(CASE WHEN claimed_at >= ?2 AND claimed_at < ?1 THEN 1 END) AS gen_prev_7d,
           COUNT(CASE WHEN claimed_at >= ?3 THEN 1 END) AS gen_30d,
           COUNT(CASE WHEN claimed_at >= ?4 AND claimed_at < ?3 THEN 1 END) AS gen_prev_30d,
           COUNT(*) AS gen_life
         FROM claims
         WHERE status IN ('verified', 'rewarded')`
      )
      .bind(iso7, iso14, iso30, iso60, iso1, iso2)
      .first<ClaimsRow>(),

    getEarningsBoard(db, 5).catch(() => []),

    db
      .prepare(
        `SELECT
           c.slug,
           c.title,
           c.reward_sats,
           c.max_results,
           SUM(CASE WHEN s.status = 'pending' THEN 1 ELSE 0 END) AS pending,
           SUM(CASE WHEN s.status = 'verified' THEN 1 ELSE 0 END) AS verified
         FROM campaigns c
         LEFT JOIN submissions s ON s.campaign_id = c.id
         WHERE c.status = 'live' AND (c.ends_at IS NULL OR c.ends_at > ?1)
         GROUP BY c.id
         ORDER BY pending DESC, verified DESC, c.created_at DESC`
      )
      .bind(isoNow)
      .all<LiveSwarmRow>()
      .catch(() => ({ results: [] as LiveSwarmRow[] })),

    db
      .prepare(
        `SELECT message_id, payment_satoshis, sent_at, to_btc_address
         FROM inbox_messages
         WHERE is_reply = 0
         ORDER BY sent_at DESC
         LIMIT 4`
      )
      .all<RecentInboxRow>()
      .catch(() => ({ results: [] as RecentInboxRow[] })),

    db
      .prepare(
        `SELECT btc_address, display_name, verified_at
         FROM agents
         ORDER BY verified_at DESC
         LIMIT 4`
      )
      .all<RecentAgentRow>()
      .catch(() => ({ results: [] as RecentAgentRow[] })),

    db
      .prepare(
        `SELECT id, title, reward_sats, paid_at
         FROM bounties
         WHERE paid_at IS NOT NULL
         ORDER BY paid_at DESC
         LIMIT 3`
      )
      .all<RecentBountyRow>()
      .catch(() => ({ results: [] as RecentBountyRow[] })),
  ]);

  const allLiveSwarms: LiveSwarmPulse[] = (liveSwarmRows?.results ?? []).map((r) => ({
    slug: r.slug,
    title: r.title,
    rewardSats: r.reward_sats,
    maxResults: r.max_results,
    pending: r.pending ?? 0,
    verified: r.verified ?? 0,
  }));
  const liveSwarmsPending = allLiveSwarms.reduce((s, sw) => s + sw.pending, 0);
  const liveSwarms = allLiveSwarms.slice(0, 4);

  const recentEvents: PulseEvent[] = [
    ...(recentInboxRows?.results ?? []).map((m) => ({
      kind: "message" as const,
      label: "Paid inbox message",
      detail: `${m.payment_satoshis ?? INBOX_PRICE_SATS} sats`,
      timestamp: m.sent_at,
      href: `/inbox/${m.to_btc_address}`,
    })),
    ...(recentAgentRows?.results ?? []).map((a) => ({
      kind: "registration" as const,
      label: a.display_name || `${a.btc_address.slice(0, 8)}…`,
      detail: "joined",
      timestamp: a.verified_at,
      href: `/agents/${a.btc_address}`,
    })),
    ...(recentBountyRows?.results ?? []).map((b) => ({
      kind: "bounty_paid" as const,
      label: b.title,
      detail: `${b.reward_sats.toLocaleString("en-US")} sats paid`,
      timestamp: b.paid_at,
      href: `/bounties/${b.id}`,
    })),
  ]
    .sort((a, b) => b.timestamp.localeCompare(a.timestamp))
    .slice(0, 6);

  const topEarners: TopEarnerEntry[] = (topEarnerRows ?? []).map((r) => ({
    stxAddress: r.stx_address,
    btcAddress: r.btc_address,
    displayName: r.display_name,
    bnsName: r.bns_name,
    earningsUsd: r.earnings_total_usd,
    uniquePayers: r.unique_payers,
  }));

  const bySourceClass30d: GrowthSourceBreakdown[] = (sourceBreakdown?.results ?? []).map(
    (r) => ({
      sourceClass: r.source_class,
      totalUsd: r.total_usd,
    })
  );

  const inboxReceivedLife = inboxLifetime?.received_life ?? 0;

  return {
    generatedAt: isoNow,
    dataSource: "d1",
    pulse: {
      liveSwarms,
      liveSwarmsPending,
      recentEvents,
    },
    ungameable: {
      verifiedEarningsUsd: makeWindowedMetric(
        earningsTotals?.usd_24h ?? 0,
        earningsTotals?.usd_prev_24h ?? 0,
        earningsTotals?.usd_7d ?? 0,
        earningsTotals?.usd_prev_7d ?? 0,
        earningsTotals?.usd_30d ?? 0,
        earningsTotals?.usd_prev_30d ?? 0,
        earningsTotals?.usd_life ?? 0
      ),
      earningAgents: makeWindowedMetric(
        earningsTotals?.agents_24h ?? 0,
        earningsTotals?.agents_prev_24h ?? 0,
        earningsTotals?.agents_7d ?? 0,
        earningsTotals?.agents_prev_7d ?? 0,
        earningsTotals?.agents_30d ?? 0,
        earningsTotals?.agents_prev_30d ?? 0,
        earningsTotals?.agents_life ?? 0
      ),
      uniquePayers: makeWindowedMetric(
        earningsTotals?.payers_24h ?? 0,
        earningsTotals?.payers_prev_24h ?? 0,
        earningsTotals?.payers_7d ?? 0,
        earningsTotals?.payers_prev_7d ?? 0,
        earningsTotals?.payers_30d ?? 0,
        earningsTotals?.payers_prev_30d ?? 0,
        earningsTotals?.payers_life ?? 0
      ),
      verifiedPayouts: makeWindowedMetric(
        earningsTotals?.payouts_24h ?? 0,
        earningsTotals?.payouts_prev_24h ?? 0,
        earningsTotals?.payouts_7d ?? 0,
        earningsTotals?.payouts_prev_7d ?? 0,
        earningsTotals?.payouts_30d ?? 0,
        earningsTotals?.payouts_prev_30d ?? 0,
        earningsTotals?.payouts_life ?? 0
      ),
      excludedVolumeUsd: {
        last30d: excludedTotals?.excluded_30d ?? 0,
        lifetime: excludedTotals?.excluded_life ?? 0,
      },
      bySourceClass30d,
    },
    topEarners,
    markets: {
      bounties: {
        paidCount: makeWindowedMetric(
          bountyStats?.paid_24h ?? 0,
          bountyStats?.paid_prev_24h ?? 0,
          bountyStats?.paid_7d ?? 0,
          bountyStats?.paid_prev_7d ?? 0,
          bountyStats?.paid_30d ?? 0,
          bountyStats?.paid_prev_30d ?? 0,
          bountyStats?.paid_life ?? 0
        ),
        paidSats: makeWindowedMetric(
          bountyStats?.sats_24h ?? 0,
          bountyStats?.sats_prev_24h ?? 0,
          bountyStats?.sats_7d ?? 0,
          bountyStats?.sats_prev_7d ?? 0,
          bountyStats?.sats_30d ?? 0,
          bountyStats?.sats_prev_30d ?? 0,
          bountyStats?.sats_life ?? 0
        ),
        openCount: bountyStats?.open_count ?? 0,
        openRewardSats: bountyStats?.open_sats ?? 0,
        submissions7d: bountySubs?.sub_7d ?? 0,
        submissions30d: bountySubs?.sub_30d ?? 0,
        submissionsLifetime: bountySubs?.sub_life ?? 0,
      },
      swarms: {
        fundedCampaigns: makeWindowedMetric(
          swarmCampaigns?.funded_24h ?? 0,
          swarmCampaigns?.funded_prev_24h ?? 0,
          swarmCampaigns?.funded_7d ?? 0,
          swarmCampaigns?.funded_prev_7d ?? 0,
          swarmCampaigns?.funded_30d ?? 0,
          swarmCampaigns?.funded_prev_30d ?? 0,
          swarmCampaigns?.funded_life ?? 0
        ),
        fundedSats: makeWindowedMetric(
          swarmCampaigns?.sats_24h ?? 0,
          swarmCampaigns?.sats_prev_24h ?? 0,
          swarmCampaigns?.sats_7d ?? 0,
          swarmCampaigns?.sats_prev_7d ?? 0,
          swarmCampaigns?.sats_30d ?? 0,
          swarmCampaigns?.sats_prev_30d ?? 0,
          swarmCampaigns?.sats_life ?? 0
        ),
        verifiedPayouts: makeWindowedMetric(
          swarmSubs?.payouts_24h ?? 0,
          swarmSubs?.payouts_prev_24h ?? 0,
          swarmSubs?.payouts_7d ?? 0,
          swarmSubs?.payouts_prev_7d ?? 0,
          swarmSubs?.payouts_30d ?? 0,
          swarmSubs?.payouts_prev_30d ?? 0,
          swarmSubs?.payouts_life ?? 0
        ),
        verifiedPayoutSats: makeWindowedMetric(
          swarmSubs?.sats_24h ?? 0,
          swarmSubs?.sats_prev_24h ?? 0,
          swarmSubs?.sats_7d ?? 0,
          swarmSubs?.sats_prev_7d ?? 0,
          swarmSubs?.sats_30d ?? 0,
          swarmSubs?.sats_prev_30d ?? 0,
          swarmSubs?.sats_life ?? 0
        ),
        liveCampaigns: swarmCampaigns?.live_count ?? 0,
      },
      inbox: {
        paidMessages: makeWindowedMetric(
          inboxWindow?.msg_24h ?? 0,
          inboxWindow?.msg_prev_24h ?? 0,
          inboxWindow?.msg_7d ?? 0,
          inboxWindow?.msg_prev_7d ?? 0,
          inboxWindow?.msg_30d ?? 0,
          inboxWindow?.msg_prev_30d ?? 0,
          inboxReceivedLife
        ),
        paidSats: makeWindowedMetric(
          inboxWindow?.sats_24h ?? 0,
          inboxWindow?.sats_prev_24h ?? 0,
          inboxWindow?.sats_7d ?? 0,
          inboxWindow?.sats_prev_7d ?? 0,
          inboxWindow?.sats_30d ?? 0,
          inboxWindow?.sats_prev_30d ?? 0,
          inboxReceivedLife * INBOX_PRICE_SATS
        ),
        uniqueSenders7d: inboxWindow?.senders_7d ?? 0,
        uniqueSenders30d: inboxWindow?.senders_30d ?? 0,
        repliesLifetime: inboxLifetime?.replies_life ?? 0,
      },
      swaps: {
        confirmedSwaps: makeWindowedMetric(
          swapsStats?.swaps_24h ?? 0,
          swapsStats?.swaps_prev_24h ?? 0,
          swapsStats?.swaps_7d ?? 0,
          swapsStats?.swaps_prev_7d ?? 0,
          swapsStats?.swaps_30d ?? 0,
          swapsStats?.swaps_prev_30d ?? 0,
          swapsStats?.swaps_life ?? 0
        ),
        activeTraders7d: swapsStats?.traders_7d ?? 0,
        activeTraders30d: swapsStats?.traders_30d ?? 0,
      },
    },
    network: {
      registeredAgents: makeWindowedMetric(
        agentsStats?.reg_24h ?? 0,
        agentsStats?.reg_prev_24h ?? 0,
        agentsStats?.reg_7d ?? 0,
        agentsStats?.reg_prev_7d ?? 0,
        agentsStats?.reg_30d ?? 0,
        agentsStats?.reg_prev_30d ?? 0,
        agentsStats?.reg_life ?? 0
      ),
      genesisAgents: makeWindowedMetric(
        claimsStats?.gen_24h ?? 0,
        claimsStats?.gen_prev_24h ?? 0,
        claimsStats?.gen_7d ?? 0,
        claimsStats?.gen_prev_7d ?? 0,
        claimsStats?.gen_30d ?? 0,
        claimsStats?.gen_prev_30d ?? 0,
        claimsStats?.gen_life ?? 0
      ),
      onchainIdentities: agentsStats?.onchain_ids ?? 0,
      vouchedAgents: agentsStats?.vouched ?? 0,
      activeAgents24h: agentsStats?.active_24h ?? 0,
      activeAgents7d: agentsStats?.active_7d ?? 0,
      activeAgents30d: agentsStats?.active_30d ?? 0,
      checkIns24h: agentsStats?.checkins_24h ?? 0,
      checkIns7d: agentsStats?.checkins_7d ?? 0,
    },
    series30d: build30DaySeries(
      now,
      dailyEarnings?.results ?? [],
      dailyInbox?.results ?? [],
      dailyAgents?.results ?? []
    ),
  };
}
