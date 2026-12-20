/**
 * AIBTC Swarm: quick launch and the platform-paid taste.
 *
 * A sponsor launches with one line. If a taste slot is free today the swarm
 * goes live at once, unfunded, and the platform pays its first results. The
 * sponsor tops up the full plan to keep it going. Every number the operator
 * decided lives here.
 */
import { getTemplate, isTemplateId } from "./catalog";
import type { Campaign, Template, TemplateId } from "./types";
import { LIMITS, lengthError, validateLink } from "./validate";

/** Results per new swarm that the platform pays for. */
export const TASTE_RESULTS = 3;
/** What the platform pays per taste result, in sats. */
export const TASTE_REWARD_SATS = 500;
/** Taste swarms that may start per UTC day, across the whole platform. */
export const TASTE_SLOTS_PER_DAY = 3;
/** Quick launches per creator (hashed IP) per UTC day, taste or not. */
export const QUICK_LAUNCHES_PER_CREATOR_PER_DAY = 3;
/** Quick launches run this long; a taste window is the same. */
export const QUICK_DURATION_DAYS = 7;
/** Salt for creator_hash = sha256(ip + salt). Fixed so the daily count works across requests. */
export const CREATOR_SALT = "aibtc-swarm-quick-launch-v1";

export const WHAT_LIMITS = { min: 8, max: 200 } as const;
export const ANONYMOUS_SPONSOR = "Anonymous sponsor";

/** ISO time of the most recent UTC midnight, the start of the "per day" windows. */
export function utcDayStart(now: Date = new Date()): string {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
}

export interface QuickInput {
  templateId: TemplateId;
  /** One line: what agents should do or share. Whitespace collapsed. */
  what: string;
  /** Optional https link, "" when absent. */
  link: string;
  /** Optional, "" when absent. */
  sponsorName: string;
}

export type QuickField = keyof QuickInput;
export type QuickErrors = Partial<Record<QuickField, string>>;

function oneLine(v: unknown): string {
  return typeof v === "string" ? v.replace(/\s+/g, " ").trim() : "";
}

export function parseQuick(body: Record<string, unknown>): { ok: true; input: QuickInput } | { ok: false; fields: QuickErrors } {
  const rawTemplateId = oneLine(body.templateId);
  const templateId = rawTemplateId || "find";
  const what = oneLine(body.what);
  const link = oneLine(body.link);
  const sponsorName = oneLine(body.sponsorName);
  const fields: QuickErrors = {};
  if (rawTemplateId && !isTemplateId(rawTemplateId)) fields.templateId = "Pick what kind of swarm this is.";
  const whatError = lengthError("description", what, WHAT_LIMITS.min, WHAT_LIMITS.max);
  if (whatError) fields.what = whatError;
  const linkError = validateLink(link);
  if (linkError) fields.link = linkError;
  if (sponsorName) {
    const nameError = lengthError("name", sponsorName, LIMITS.sponsorName.min, LIMITS.sponsorName.max);
    if (nameError) fields.sponsorName = nameError;
  }
  if (Object.keys(fields).length > 0) return { ok: false, fields };
  return { ok: true, input: { templateId: templateId as TemplateId, what, link, sponsorName } };
}

/** The sponsor's line as a title: cut at a word boundary to fit the title limit. */
export function quickTitle(what: string): string {
  const max = LIMITS.title.max;
  if (what.length <= max) return what;
  const cut = what.slice(0, max - 1);
  const space = cut.lastIndexOf(" ");
  return `${(space >= LIMITS.title.min ? cut.slice(0, space) : cut).replace(/[\s,.;:-]+$/, "")}…`;
}

/** "https://www.example.com/x" -> "example.com", capped at the sponsor-name limit. */
export function sponsorFromLink(link: string): string {
  if (!link) return ANONYMOUS_SPONSOR;
  const host = new URL(link).hostname.replace(/^www\./, "");
  return host.length >= LIMITS.sponsorName.min ? host.slice(0, LIMITS.sponsorName.max) : ANONYMOUS_SPONSOR;
}

/**
 * The sponsor's line leads (it becomes the summary), then the link, then the
 * template's guidance. Template briefs point "below" at the task; here the task
 * is above them.
 */
export function quickBrief(t: Template, what: string, link: string): string {
  const guidance = t.defaultBrief.replace(/\bbelow\b/g, "above");
  return [what, link ? `Link: ${link}` : null, guidance].filter(Boolean).join("\n\n");
}

/** Everything a quick launch stores, filled from the template. */
export function quickCampaign(input: QuickInput) {
  const t = getTemplate(input.templateId);
  return {
    templateId: input.templateId,
    title: quickTitle(input.what),
    sponsorName: input.sponsorName || sponsorFromLink(input.link),
    ...(input.link ? { sponsorUrl: input.link } : {}),
    brief: quickBrief(t, input.what, input.link),
    proofRule: t.defaultProofRule,
    durationDays: QUICK_DURATION_DAYS,
    rewardSats: t.typicalRewardSats,
    maxResults: t.defaultMaxResults,
    paymentMethod: "sbtc",
  };
}

/** A swarm still needs the sponsor's payment: never funded, or running on the taste. */
export function needsFunding(c: Pick<Campaign, "status" | "funded">): boolean {
  return c.status === "awaiting-payment" || (c.status === "live" && !c.funded);
}

/** Taste places left on an unfunded taste swarm; null when there is no running taste. */
export function tasteLeft(c: Pick<Campaign, "funded" | "taste">): number | null {
  if (c.funded || !c.taste) return null;
  return Math.max(0, c.taste.results - c.taste.used);
}

/** Verified results paid from the sponsor's plan: none before the top-up, and taste-rate entries never count. */
export function planVerified(c: Pick<Campaign, "funded" | "taste" | "stats">): number {
  return c.funded ? Math.max(0, c.stats.verified - (c.taste?.used ?? 0)) : 0;
}

/**
 * Places open to new entries now, out of how many, and what each pays. On a
 * running taste: the taste places at the taste rate; otherwise the plan.
 */
export function openPlaces(c: Pick<Campaign, "funded" | "taste" | "stats" | "maxResults" | "rewardSats">): {
  left: number;
  of: number;
  rewardSats: number;
  onTaste: boolean;
} {
  const taste = tasteLeft(c);
  if (taste !== null && c.taste) return { left: taste, of: c.taste.results, rewardSats: c.taste.rewardSats, onTaste: true };
  return { left: Math.max(0, c.maxResults - planVerified(c) - c.stats.pending), of: c.maxResults, rewardSats: c.rewardSats, onTaste: false };
}
