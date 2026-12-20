import {
  MAX_RESULTS_MAX,
  MAX_RESULTS_MIN,
  REWARD_MAX_SATS,
  REWARD_MIN_SATS,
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

export const DURATION_OPTIONS = [7, 14, 30, 60] as const;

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

/** Optional https link (sponsor site, quick-launch link). Empty is fine. */
export function validateLink(value: string): string | undefined {
  const url = value.trim();
  if (url && !/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}(\/\S*)?$/i.test(url)) return "Use a full link that starts with https://, or leave it empty.";
  if (url.length > 200) return "The link can be at most 200 characters.";
  return undefined;
}

/** First paragraph of the brief, used on cards and in meta descriptions. */
export function summaryFromBrief(brief: string): string {
  return brief.trim().split(/\n\s*\n/)[0].slice(0, 200);
}

export function validateTemplate(d: CampaignDraft): DraftErrors {
  return d.templateId ? {} : { templateId: "Pick a template to start from." };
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
  if (!(DURATION_OPTIONS as readonly number[]).includes(d.durationDays)) {
    errors.durationDays = "Pick how long the swarm runs.";
  }
  return errors;
}

export function validateBudget(d: CampaignDraft): DraftErrors {
  const errors: DraftErrors = {};
  const reward = parseWhole(d.rewardSats);
  if (reward === null) errors.rewardSats = "Enter a whole number of sats.";
  else if (reward < REWARD_MIN_SATS) errors.rewardSats = `The minimum reward is ${formatSats(REWARD_MIN_SATS)} sats.`;
  else if (reward > REWARD_MAX_SATS) errors.rewardSats = `The maximum reward is ${formatSats(REWARD_MAX_SATS)} sats per result.`;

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
