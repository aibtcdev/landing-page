import type { Quote } from "./types";

/** Platform fee in basis points: 1000 = 10% of the reward budget. */
export const PLATFORM_FEE_BPS = 1000;

/**
 * Fixed BTC/USD rate used only for "approx $" hints in the UI. Never used to
 * charge anyone: card and stablecoin amounts are quoted live at payment time.
 */

export const SATS_PER_BTC = 100_000_000;

export const REWARD_MIN_SATS = 100;
export const REWARD_MAX_SATS = 1_000_000;
export const MAX_RESULTS_MIN = 1;
export const MAX_RESULTS_MAX = 10_000;

/**
 * Reward budget, platform fee and total for a campaign.
 * The fee rounds up to the next whole sat so the platform never under-collects.
 */
export function quote(rewardSats: number, maxResults: number): Quote {
  const reward = Math.max(0, Math.floor(rewardSats));
  const results = Math.max(0, Math.floor(maxResults));
  const budgetSats = reward * results;
  const feeSats = Math.ceil((budgetSats * PLATFORM_FEE_BPS) / 10_000);
  return { rewardSats: reward, maxResults: results, budgetSats, feeSats, totalSats: budgetSats + feeSats };
}

/** Unused reward budget plus its share of the fee, refunded after the end date. */
export function refundSats(q: Quote, verifiedResults: number): number {
  const used = Math.min(Math.max(0, Math.floor(verifiedResults)), q.maxResults);
  return quote(q.rewardSats, q.maxResults - used).totalSats;
}

export function satsToUsd(sats: number, btcUsd: number): number {
  return (sats / SATS_PER_BTC) * btcUsd;
}

/** "250,000". Fixed locale so server and client render the same string. */
export function formatSats(n: number): string {
  return Math.round(n).toLocaleString("en-US");
}

/** "1.2k", "250k", "1.5M": for dense counters only, never for a price. */
export function formatSatsShort(n: number): string {
  if (n >= 1_000_000) return `${trimZero((n / 1_000_000).toFixed(1))}M`;
  if (n >= 10_000) return `${Math.round(n / 1_000)}k`;
  if (n >= 1_000) return `${trimZero((n / 1_000).toFixed(1))}k`;
  return String(n);
}

function trimZero(s: string): string {
  return s.endsWith(".0") ? s.slice(0, -2) : s;
}

/** "$220", "$0.50", "$1,250". Cents only below $10. */
export function formatUsd(usd: number): string {
  const digits = usd < 10 ? 2 : 0;
  return usd.toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

/** Share of the budget already paid, 0..1. */
export function paidFraction(paidSats: number, budgetSats: number): number {
  if (budgetSats <= 0) return 0;
  return Math.min(1, Math.max(0, paidSats / budgetSats));
}
