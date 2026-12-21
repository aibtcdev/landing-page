import { ASSET_META, isSwarmAsset } from "./catalog";
import {
  MAX_RESULTS_MAX,
  MAX_RESULTS_MIN,
  formatAssetAmount,
  formatSats,
} from "./pricing";

/** Everything the launch wizard collects. Numbers stay strings until checked. */
export interface CampaignDraft {
  templateId: string;
  title: string;
  sponsorName: string;
  /** Optional https link to the sponsor's site; Share posts are checked for it. */
  sponsorUrl: string;
  brief: string;
  proofRule: string;
  durationDays: number;
  rewardSats: string;
  maxResults: string;
  paymentMethod: string;
}

export type DraftField = keyof CampaignDraft;
export type DraftErrors = Partial<Record<DraftField, string>>;

export const DURATION_OPTIONS = [1, 3, 5] as const;
export const DURATION_MIN_DAYS = 1;
export const DURATION_MAX_DAYS = 90;

export const LIMITS = {
  title: { min: 8, max: 80 },
  sponsorName: { min: 2, max: 60 },
  brief: { min: 40, max: 2_000 },
  proofRule: { min: 20, max: 500 },
} as const;

/** "Add a title." / "The title needs at least 8 characters (3 now)." */
export function lengthError(label: string, value: string, min: number, max: number): string | undefined {
  const n = value.trim().length;
  if (n === 0) return `Add a ${label}.`;
  if (n < min) return `The ${label} needs at least ${min} characters (${n} now).`;
  if (n > max) return `The ${label} can be at most ${max} characters (${n} now).`;
  return undefined;
}

/** Parse a whole-number input. Accepts "1,000" and "1000"; rejects decimals. */
export function parseWhole(value: string): number | null {
  const cleaned = value.replace(/[,_\s]/g, "");
  if (!/^\d+$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isSafeInteger(n) ? n : null;
}

/**
 * Parse a reward input into base units for `asset`.
 * - sbtc: whole sats ("1,000" -> 1000)
 * - stx / usdcx: decimal with up to 6 fractional digits ("1.5" -> 1_500_000)
 */
export function parseAssetReward(value: string, asset: "sbtc" | "stx" | "usdcx"): number | null {
  if (asset === "sbtc") return parseWhole(value);
  const cleaned = value.replace(/[,_\s]/g, "");
  const m = cleaned.match(/^(\d+)(?:\.(\d{1,6}))?$/);
  if (!m) return null;
  const whole = Number(m[1]);
  const frac = m[2] ? Number(m[2].padEnd(6, "0")) : 0;
  const units = whole * 1_000_000 + frac;
  return Number.isSafeInteger(units) ? units : null;
}

/** Optional https link (sponsor site, quick-launch link). Empty is fine. */
export function validateLink(value: string): string | undefined {
  const url = value.trim();
  if (url) {
    if (url.length > 200) return "The link can be at most 200 characters.";
    if (/\s/.test(url)) return "Use a full link that starts with https://, or leave it empty.";
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return "Use a full link that starts with https://, or leave it empty.";
    }
    const host = parsed.hostname;
    if (
      parsed.protocol !== "https:" ||
      !host.includes(".") ||
      host.startsWith(".") ||
      host.endsWith(".")
    ) {
      return "Use a full link that starts with https://, or leave it empty.";
    }
  }
  return undefined;
}

/** First paragraph of the brief, used on cards and in meta descriptions. */
export function summaryFromBrief(brief: string): string {
  return brief.trim().split(/\n\s*\n/)[0].slice(0, 200);
}

export function validateTask(d: CampaignDraft): DraftErrors {
  const errors: DraftErrors = {};
  const checks: [DraftField, string, { min: number; max: number }][] = [
    ["title", "title", LIMITS.title],
    ["sponsorName", "sponsor name", LIMITS.sponsorName],
    ["brief", "brief", LIMITS.brief],
    ["proofRule", "proof rule", LIMITS.proofRule],
  ];
  for (const [field, label, { min, max }] of checks) {
    const msg = lengthError(label, String(d[field]), min, max);
    if (msg) errors[field] = msg;
  }
  const urlError = validateLink(d.sponsorUrl);
  if (urlError) errors.sponsorUrl = urlError;
  if (!Number.isInteger(d.durationDays) || d.durationDays < DURATION_MIN_DAYS || d.durationDays > DURATION_MAX_DAYS) {
    errors.durationDays = `Enter a whole number between ${DURATION_MIN_DAYS} and ${DURATION_MAX_DAYS} days.`;
  }
  return errors;
}

export function validateBudget(d: CampaignDraft): DraftErrors {
  const errors: DraftErrors = {};
  const asset = isSwarmAsset(d.paymentMethod) ? d.paymentMethod : "sbtc";
  const meta = ASSET_META[asset];
  const reward = parseAssetReward(d.rewardSats, asset);
  if (reward === null) {
    errors.rewardSats =
      asset === "sbtc"
        ? "Enter a whole number of sats."
        : `Enter a valid ${meta.inputUnit} amount (up to ${meta.decimals} decimals).`;
  } else if (reward < meta.minRewardUnits) {
    errors.rewardSats = `The minimum reward is ${formatAssetAmount(meta.minRewardUnits, asset)}.`;
  } else if (reward > meta.maxRewardUnits) {
    errors.rewardSats = `The maximum reward is ${formatAssetAmount(meta.maxRewardUnits, asset)} per result.`;
  }

  const results = parseWhole(d.maxResults);
  if (results === null) errors.maxResults = "Enter a whole number of results.";
  else if (results < MAX_RESULTS_MIN) errors.maxResults = "Allow at least 1 result.";
  else if (results > MAX_RESULTS_MAX) errors.maxResults = `The maximum is ${formatSats(MAX_RESULTS_MAX)} results.`;
  return errors;
}

export function validatePayment(d: CampaignDraft, availableIds: readonly string[]): DraftErrors {
  if (!d.paymentMethod) return { paymentMethod: "Choose how you will pay." };
  if (!availableIds.includes(d.paymentMethod)) return { paymentMethod: "That payment method is not available yet." };
  return {};
}
