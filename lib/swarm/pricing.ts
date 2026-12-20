import { ASSET_META } from "./catalog";
import type { Quote, SwarmAsset } from "./types";

/** Platform fee in basis points: 0 = no platform fee for now. */
export const PLATFORM_FEE_BPS = 0;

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

function splitScaled(baseUnits: number, scale: number, withCommas: boolean): string {
  const n = Math.max(0, Math.round(baseUnits));
  if (scale <= 1) return withCommas ? n.toLocaleString("en-US") : String(n);
  const whole = Math.floor(n / scale);
  const frac = n % scale;
  const wholeStr = withCommas ? whole.toLocaleString("en-US") : String(whole);
  if (frac === 0) return wholeStr;
  const digits = Math.round(Math.log10(scale));
  const fracStr = String(frac).padStart(digits, "0").replace(/0+$/, "");
  return `${wholeStr}.${fracStr}`;
}

/** Formats base units in the asset's display unit: "1,000" (sats) or "1.5" (STX/USDCx). */
export function formatAssetNumber(baseUnits: number, asset: SwarmAsset): string {
  return splitScaled(baseUnits, ASSET_META[asset].inputScale, true);
}

/** Formats base units with unit label: "1,000 sats", "1.5 STX", "1.5 USDCx". */
export function formatAssetAmount(baseUnits: number, asset: SwarmAsset): string {
  return `${formatAssetNumber(baseUnits, asset)} ${ASSET_META[asset].inputUnit}`;
}

/** Formats base units for on-chain payment instructions: "0.00001 sBTC", "1.5 STX", "1.5 USDCx". */
export function formatOnChainAmount(baseUnits: number, asset: SwarmAsset): string {
  if (asset === "sbtc") {
    return `${splitScaled(baseUnits, SATS_PER_BTC, false)} sBTC`;
  }
  return `${splitScaled(baseUnits, ASSET_META[asset].inputScale, false)} ${ASSET_META[asset].symbol}`;
}

/** Plain unformatted input value for a reward field: "1000" for sBTC, "1.5" for STX/USDCx. */
export function unitsToInputString(baseUnits: number, asset: SwarmAsset): string {
  return splitScaled(baseUnits, ASSET_META[asset].inputScale, false);
}
