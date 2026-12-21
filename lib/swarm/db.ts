/**
 * AIBTC Swarm: D1 queries (binding SWARM_DB or DB, schema in migrations/035_swarm.sql).
 * Row shapes map onto the public types in ./types so pages and the API share them.
 */
import { isSwarmAsset, isTemplateId } from "./catalog";
import { quote, refundSats } from "./pricing";
import {
  CREATOR_SALT,
  QUICK_LAUNCHES_PER_CREATOR_PER_DAY,
  TASTE_RESULTS,
  TASTE_REWARD_SATS,
  TASTE_SLOTS_PER_DAY,
  utcDayStart,
} from "./taste";
import { summaryFromBrief } from "./validate";
import type {
  Campaign,
  CampaignStatus,
  LeaderboardEntry,
  Submission,
  SubmissionStatus,
  SwarmAsset,
  TemplateId,
} from "./types";

interface CampaignRow {
  id: string;
  slug: string;
  template_id: string;
  title: string;
  sponsor_name: string;
  sponsor_url: string | null;
  summary: string;
  brief: string;
  proof_rule: string;
  rules_json: string;
  reward_sats: number;
  max_results: number;
  fee_sats: number;
  total_sats: number;
  payment_method: string;
  status: string;
  duration_days: number;
  starts_at: string | null;
  ends_at: string | null;
  created_at: string;
  taste_results: number;
  taste_reward_sats: number;
  funded_at: string | null;
  creator_address: string | null;
  verified: number | null;
  taste_verified: number | null;
  pending: number | null;
  rejected: number | null;
  agents: number | null;
  paid_sats: number | null;
}

interface SubmissionRow {
  id: string;
  campaign_id: string;
  agent_name: string;
  agent_btc: string;
  agent_stx: string | null;
  proof_url: string;
  submitted_at: string;
  status: string;
  reject_reason: string | null;
  paid_sats: number | null;
  payout_txid: string | null;
}

const CAMPAIGN_SELECT = `
  SELECT c.*,
    (SELECT COUNT(*) FROM submissions s WHERE s.campaign_id = c.id AND s.status = 'verified') AS verified,
    (SELECT COUNT(*) FROM submissions s WHERE s.campaign_id = c.id AND s.status = 'pending')  AS pending,
    (SELECT COUNT(*) FROM submissions s WHERE s.campaign_id = c.id AND s.status = 'rejected') AS rejected,
    (SELECT COUNT(DISTINCT s.agent_btc) FROM submissions s WHERE s.campaign_id = c.id)        AS agents,
    (SELECT COALESCE(SUM(s.paid_sats), 0) FROM submissions s WHERE s.campaign_id = c.id AND (c.funded_at IS NULL OR s.taste_sats IS NULL)) AS paid_sats,
    (SELECT COUNT(*) FROM submissions s WHERE s.campaign_id = c.id AND s.status = 'verified' AND s.taste_sats IS NOT NULL) AS taste_verified
  FROM campaigns c`;

function parseRules(json: string): string[] {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

export function rowToCampaign(r: CampaignRow, nowMs: number = Date.now()): Campaign {
  const templateId: TemplateId = isTemplateId(r.template_id) ? r.template_id : "share";
  const effectiveStatus: CampaignStatus =
    r.status === "live" && r.ends_at !== null && Date.parse(r.ends_at) <= nowMs
      ? "ended"
      : (r.status as CampaignStatus);
  return {
    id: r.id,
    slug: r.slug,
    templateId,
    title: r.title,
    sponsor: r.sponsor_url ? { name: r.sponsor_name, url: r.sponsor_url } : { name: r.sponsor_name },
    status: effectiveStatus,
    summary: r.summary,
    brief: r.brief,
    proofRule: r.proof_rule,
    rules: parseRules(r.rules_json),
    rewardSats: r.reward_sats,
    maxResults: r.max_results,
    asset: isSwarmAsset(r.payment_method) ? r.payment_method : "sbtc",
    // Unfunded campaigns have no window yet; show the planned one from creation.
    startsAt: r.starts_at ?? r.created_at,
    endsAt: r.ends_at ?? new Date(Date.parse(r.created_at) + r.duration_days * 86_400_000).toISOString(),
    stats: {
      verified: r.verified ?? 0,
      pending: r.pending ?? 0,
      rejected: r.rejected ?? 0,
      agents: r.agents ?? 0,
      paidSats: r.paid_sats ?? 0,
    },
    funded: r.funded_at !== null,
    ...(r.creator_address ? { creatorAddress: r.creator_address } : {}),
    taste:
      r.taste_results > 0
        ? {
            results: r.taste_results,
            rewardSats: r.taste_reward_sats,
            // Unfunded: places taken (verified + pending). Funded: entries paid at the taste rate.
            used: r.funded_at === null ? (r.verified ?? 0) + (r.pending ?? 0) : (r.taste_verified ?? 0),
          }
        : null,
  };
}

function rowToSubmission(r: SubmissionRow): Submission {
  return {
    id: r.id,
    campaignId: r.campaign_id,
    agent: {
      name: r.agent_name,
      btcAddress: r.agent_btc,
      ...(r.agent_stx ? { stxAddress: r.agent_stx } : {}),
    },
    proofUrl: r.proof_url,
    submittedAt: r.submitted_at,
    status: r.status as SubmissionStatus,
    ...(r.reject_reason ? { rejectReason: r.reject_reason } : {}),
    ...(r.paid_sats != null ? { paidSats: r.paid_sats } : {}),
    ...(r.payout_txid ? { payoutTxid: r.payout_txid } : {}),
  };
}

/** Public list: campaigns that are funded (live) or finished. Drafts stay private. */
export async function dbListCampaigns(db: D1Database): Promise<Campaign[]> {
  const { results } = await db
    .prepare(`${CAMPAIGN_SELECT} WHERE c.status IN ('live','ended') ORDER BY c.created_at DESC LIMIT 100`)
    .all<CampaignRow>();
  return results.map(rowToCampaign);
}

export async function dbGetCampaign(db: D1Database, idOrSlug: string): Promise<Campaign | null> {
  const row = await db
    .prepare(`${CAMPAIGN_SELECT} WHERE c.id = ?1 OR c.slug = ?1 LIMIT 1`)
    .bind(idOrSlug)
    .first<CampaignRow>();
  return row ? rowToCampaign(row) : null;
}

export async function dbListSubmissions(db: D1Database, campaignId: string, limit = 50): Promise<Submission[]> {
  const { results } = await db
    .prepare(
      `SELECT id, campaign_id, agent_name, agent_btc, agent_stx, proof_url, submitted_at, status, reject_reason, paid_sats, payout_txid
       FROM submissions WHERE campaign_id = ? ORDER BY submitted_at DESC LIMIT ?`
    )
    .bind(campaignId, Math.min(Math.max(limit, 1), 200))
    .all<SubmissionRow>();
  return results.map(rowToSubmission);
}

export async function dbLeaderboard(db: D1Database, campaignId: string): Promise<LeaderboardEntry[]> {
  const { results } = await db
    .prepare(
      `SELECT s.agent_name, s.agent_btc,
              SUM(s.status = 'verified') AS verified, COUNT(*) AS submitted,
              COALESCE(SUM(CASE WHEN c.funded_at IS NULL OR s.taste_sats IS NULL THEN s.paid_sats ELSE 0 END), 0) AS earned
       FROM submissions s JOIN campaigns c ON c.id = s.campaign_id
       WHERE s.campaign_id = ?
       GROUP BY s.agent_btc ORDER BY verified DESC, earned DESC, MIN(s.submitted_at) ASC LIMIT 50`
    )
    .bind(campaignId)
    .all<{ agent_name: string; agent_btc: string; verified: number; submitted: number; earned: number }>();
  return results.map((r, i) => ({
    rank: i + 1,
    agent: { name: r.agent_name, btcAddress: r.agent_btc },
    verified: r.verified,
    submitted: r.submitted,
    earnedSats: r.earned,
  }));
}

export async function dbTotals(
  db: D1Database,
  now: Date = new Date()
): Promise<{ campaignsLive: number; resultsVerified: number; satsPaid: number }> {
  const row = await db
    .prepare(
      // Taste swarms (live, unfunded) stay out of the public counters until topped up.
      // satsPaid only sums sBTC payouts (taste entries are always paid in sBTC).
      `SELECT (SELECT COUNT(*) FROM campaigns WHERE status = 'live' AND funded_at IS NOT NULL AND (ends_at IS NULL OR ends_at > ?1)) AS live,
              (SELECT COUNT(*) FROM submissions s JOIN campaigns c ON c.id = s.campaign_id
                 WHERE s.status = 'verified' AND c.funded_at IS NOT NULL) AS verified,
              (SELECT COALESCE(SUM(s.paid_sats), 0) FROM submissions s JOIN campaigns c ON c.id = s.campaign_id
                 WHERE c.funded_at IS NOT NULL AND (c.payment_method = 'sbtc' OR s.taste_sats IS NOT NULL)) AS paid`
    )
    .bind(now.toISOString())
    .first<{ live: number; verified: number; paid: number }>();
  return { campaignsLive: row?.live ?? 0, resultsVerified: row?.verified ?? 0, satsPaid: row?.paid ?? 0 };
}

export interface NewCampaign {
  templateId: TemplateId;
  title: string;
  sponsorName: string;
  sponsorUrl?: string;
  brief: string;
  proofRule: string;
  durationDays: number;
  rewardSats: number;
  maxResults: number;
  paymentMethod: string;
  creatorAddress?: string;
}

const ID_ALPHABET = "abcdefghijkmnpqrstuvwxyz23456789";

function randomString(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(length));
  let out = "";
  for (const b of bytes) out += ID_ALPHABET[b & 0x1f];
  return out;
}

export function slugify(title: string): string {
  return (
    title
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 48)
      .replace(/-+$/g, "") || "campaign"
  );
}

export async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Hash that identifies a quick-launch creator for the daily limit, without storing the IP. */
export async function creatorHash(ip: string): Promise<string> {
  return sha256Hex(`${ip}|${CREATOR_SALT}`);
}

interface InsertOptions {
  status: "awaiting-payment" | "live";
  startsAt: string | null;
  endsAt: string | null;
  fundedAt: string | null;
  creatorAddress: string | null;
  tasteResults: number;
  tasteRewardSats: number;
  creatorHash: string | null;
  createdAt: string;
  /** SQL condition: the row is inserted only while it holds. May use ?23 (creator hash) and ?25 onwards (`params`). */
  guard: string;
  params: unknown[];
}

const RESERVED_SLUGS = new Set(["new", "llms.txt"]);

/**
 * One conditional INSERT ... SELECT ... WHERE guard. A single statement, so
 * a guard that counts rows (taste slots, creator limit) cannot be raced.
 * Returns the new campaign and its one-time manage token (only its hash is
 * stored), or null when the guard refused the row.
 */
async function insertCampaign(
  db: D1Database,
  input: NewCampaign,
  o: InsertOptions
): Promise<{ campaign: Campaign; manageToken: string } | null> {
  const q = quote(input.rewardSats, input.maxResults);
  const id = `sw_${randomString(8)}`;
  const baseSlug = slugify(input.title);
  const fallbackSlug = `${baseSlug}-${id.slice(3, 7)}`;
  const firstSlug = RESERVED_SLUGS.has(baseSlug) ? fallbackSlug : baseSlug;
  const manageToken = `swm_${randomString(32)}`;
  const manageTokenHash = await sha256Hex(manageToken);

  const runInsert = (slug: string) =>
    db
      .prepare(
        `INSERT INTO campaigns (id, slug, template_id, title, sponsor_name, sponsor_url, summary, brief, proof_rule,
           rules_json, reward_sats, max_results, fee_sats, total_sats, payment_method, status, duration_days, manage_token_hash,
           starts_at, ends_at, taste_results, taste_reward_sats, creator_hash, created_at, funded_at, creator_address)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26
         WHERE ${o.guard}`
      )
      .bind(
        id,
        slug,
        input.templateId,
        input.title.trim(),
        input.sponsorName.trim(),
        input.sponsorUrl ?? null,
        summaryFromBrief(input.brief),
        input.brief.trim(),
        input.proofRule.trim(),
        "[]",
        q.rewardSats,
        q.maxResults,
        q.feeSats,
        q.totalSats,
        input.paymentMethod,
        o.status,
        input.durationDays,
        manageTokenHash,
        o.startsAt,
        o.endsAt,
        o.tasteResults,
        o.tasteRewardSats,
        o.creatorHash,
        o.createdAt,
        o.fundedAt,
        o.creatorAddress,
        ...o.params
      )
      .run();

  let res: D1Result;
  try {
    res = await runInsert(firstSlug);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/UNIQUE/i.test(msg) && /slug/i.test(msg) && firstSlug !== fallbackSlug) {
      res = await runInsert(fallbackSlug);
    } else {
      throw err;
    }
  }
  if ((res.meta?.changes ?? 0) === 0) return null;
  const campaign = await dbGetCampaign(db, id);
  if (!campaign) throw new Error("campaign insert did not persist");
  return { campaign, manageToken };
}

/** Inserts a live campaign signed by a sponsor's Stacks wallet. Agents can submit immediately; sponsors pay verified results directly. */
export async function dbCreateCampaign(
  db: D1Database,
  input: NewCampaign,
  now: Date = new Date()
): Promise<{ campaign: Campaign; manageToken: string }> {
  const nowIso = now.toISOString();
  const endsIso = new Date(now.getTime() + input.durationDays * 86_400_000).toISOString();
  const created = await insertCampaign(db, input, {
    status: "live",
    startsAt: nowIso,
    endsAt: endsIso,
    fundedAt: nowIso,
    creatorAddress: input.creatorAddress ?? null,
    tasteResults: 0,
    tasteRewardSats: 0,
    creatorHash: null,
    createdAt: nowIso,
    guard: "1",
    params: [],
  });
  if (!created) throw new Error("campaign insert was refused");
  return created;
}

const CREATOR_HAS_ROOM = `(SELECT COUNT(*) FROM campaigns WHERE creator_hash = ?23 AND created_at >= ?27) < ${QUICK_LAUNCHES_PER_CREATOR_PER_DAY}`;
const TASTE_SLOT_FREE = `(SELECT COUNT(*) FROM campaigns WHERE taste_results > 0 AND created_at >= ?27) < ${TASTE_SLOTS_PER_DAY}`;

/**
 * Quick launch. Claims one of today's taste slots if one is free (the swarm
 * goes live now, unfunded, with the platform paying its first results);
 * otherwise creates it awaiting payment. Both inserts check the creator's
 * daily limit in the same statement. "creator-limit" when that is used up.
 */
export async function dbQuickLaunch(
  db: D1Database,
  input: NewCampaign,
  creator: string,
  now: Date = new Date()
): Promise<{ campaign: Campaign; manageToken: string; taste: boolean } | "creator-limit"> {
  const base = { creatorHash: creator, createdAt: now.toISOString(), fundedAt: null, creatorAddress: null, params: [utcDayStart(now)] };
  const taste = await insertCampaign(db, input, {
    ...base,
    status: "live",
    startsAt: now.toISOString(),
    endsAt: new Date(now.getTime() + input.durationDays * 86_400_000).toISOString(),
    tasteResults: TASTE_RESULTS,
    tasteRewardSats: TASTE_REWARD_SATS,
    guard: `${TASTE_SLOT_FREE} AND ${CREATOR_HAS_ROOM}`,
  });
  if (taste) return { ...taste, taste: true };
  const unpaid = await insertCampaign(db, input, {
    ...base,
    status: "awaiting-payment",
    startsAt: null,
    endsAt: null,
    tasteResults: 0,
    tasteRewardSats: 0,
    guard: CREATOR_HAS_ROOM,
  });
  return unpaid ? { ...unpaid, taste: false } : "creator-limit";
}

export interface CampaignEdit {
  title: string;
  sponsorName: string;
  sponsorUrl: string | null;
  brief: string;
  proofRule: string;
  /** True when the caller is attempting to change proofRule or sponsorUrl. */
  lockedTextEdited?: boolean;
  /** Only while unfunded: the plan the top-up pays for. Fee and total are recomputed. */
  budget?: { rewardSats: number; maxResults: number; durationDays: number; paymentMethod?: SwarmAsset };
}

/**
 * Sponsor edit from the manage page. Ended campaigns cannot be edited.
 * Title, sponsor name, and brief are editable while live/awaiting-payment;
 * proof rule, website, and budget are locked once funded (checked in the UPDATE
 * itself so a concurrent top-up cannot be raced). The slug stays, so links keep working.
 */
export async function dbUpdateCampaign(
  db: D1Database,
  id: string,
  e: CampaignEdit,
  now: Date = new Date()
): Promise<"ok" | "funded" | "ended" | "not-found"> {
  const nowIso = now.toISOString();
  const baseText = [e.title.trim(), e.sponsorName.trim(), summaryFromBrief(e.brief), e.brief.trim()];
  const notEnded = `status != 'ended' AND NOT (status = 'live' AND ends_at IS NOT NULL AND ends_at <= ?2)`;
  let res: D1Result;
  if (e.budget) {
    const q = quote(e.budget.rewardSats, e.budget.maxResults);
    res = await db
      .prepare(
        `UPDATE campaigns SET title = ?3, sponsor_name = ?4, summary = ?5, brief = ?6, sponsor_url = ?7, proof_rule = ?8,
           reward_sats = ?9, max_results = ?10, fee_sats = ?11, total_sats = ?12, duration_days = ?13,
           payment_method = COALESCE(?14, payment_method)
         WHERE id = ?1 AND funded_at IS NULL AND ${notEnded}`
      )
      .bind(
        id,
        nowIso,
        ...baseText,
        e.sponsorUrl,
        e.proofRule.trim(),
        q.rewardSats,
        q.maxResults,
        q.feeSats,
        q.totalSats,
        e.budget.durationDays,
        e.budget.paymentMethod ?? null
      )
      .run();
  } else if (e.lockedTextEdited) {
    res = await db
      .prepare(
        `UPDATE campaigns SET title = ?3, sponsor_name = ?4, summary = ?5, brief = ?6, sponsor_url = ?7, proof_rule = ?8
         WHERE id = ?1 AND funded_at IS NULL AND ${notEnded}`
      )
      .bind(id, nowIso, ...baseText, e.sponsorUrl, e.proofRule.trim())
      .run();
  } else {
    res = await db
      .prepare(`UPDATE campaigns SET title = ?3, sponsor_name = ?4, summary = ?5, brief = ?6 WHERE id = ?1 AND ${notEnded}`)
      .bind(id, nowIso, ...baseText)
      .run();
  }
  if ((res.meta?.changes ?? 0) > 0) return "ok";
  const row = await db
    .prepare(`SELECT status, ends_at, funded_at FROM campaigns WHERE id = ?`)
    .bind(id)
    .first<{ status: string; ends_at: string | null; funded_at: string | null }>();
  if (!row) return "not-found";
  if (row.status === "ended" || (row.status === "live" && row.ends_at !== null && row.ends_at <= nowIso)) return "ended";
  return "funded";
}

export interface NewSubmission {
  campaignId: string;
  agentName: string;
  agentBtc: string;
  agentStx: string | null;
  proofUrl: string;
  proofKey: string;
  signature: string;
  signedAt: string;
}

/**
 * Inserts a pending submission. When `checkCapacity` is true (default),
 * enforces live/unexpired + taste-or-plan capacity atomically in the INSERT so
 * concurrent agents cannot overshoot the cap. Returns "duplicate-agent",
 * "duplicate-proof", or "full".
 */
export async function dbInsertSubmission(
  db: D1Database,
  s: NewSubmission,
  options: { checkCapacity?: boolean; now?: Date } = {}
): Promise<{ ok: true; submission: Submission } | { ok: false; reason: "duplicate-agent" | "duplicate-proof" | "full" }> {
  const id = `sws_${randomString(10)}`;
  const checkCapacity = options.checkCapacity ?? true;
  const nowIso = (options.now ?? new Date()).toISOString();
  try {
    let res: D1Result;
    if (checkCapacity) {
      res = await db
        .prepare(
          `INSERT INTO submissions (id, campaign_id, agent_name, agent_btc, agent_stx, proof_url, proof_key, signature, signed_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
           WHERE EXISTS (
             SELECT 1 FROM campaigns c
             WHERE c.id = ?2 AND c.status = 'live' AND (c.ends_at IS NULL OR c.ends_at > ?10)
               AND CASE
                 WHEN c.funded_at IS NULL THEN
                   c.taste_results > 0
                   AND (SELECT COUNT(*) FROM submissions sub WHERE sub.campaign_id = c.id AND sub.status IN ('verified','pending')) < c.taste_results
                 ELSE
                   (SELECT COUNT(*) FROM submissions sub WHERE sub.campaign_id = c.id AND ((sub.status = 'verified' AND sub.taste_sats IS NULL) OR sub.status = 'pending')) < c.max_results
               END
           )`
        )
        .bind(id, s.campaignId, s.agentName, s.agentBtc, s.agentStx, s.proofUrl, s.proofKey, s.signature, s.signedAt, nowIso)
        .run();
      if ((res.meta?.changes ?? 0) === 0) return { ok: false, reason: "full" };
    } else {
      await db
        .prepare(
          `INSERT INTO submissions (id, campaign_id, agent_name, agent_btc, agent_stx, proof_url, proof_key, signature, signed_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9)`
        )
        .bind(id, s.campaignId, s.agentName, s.agentBtc, s.agentStx, s.proofUrl, s.proofKey, s.signature, s.signedAt)
        .run();
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (/UNIQUE/i.test(msg)) return { ok: false, reason: /proof_key/.test(msg) ? "duplicate-proof" : "duplicate-agent" };
    throw err;
  }
  const row = await db
    .prepare(
      `SELECT id, campaign_id, agent_name, agent_btc, agent_stx, proof_url, submitted_at, status, reject_reason, paid_sats, payout_txid
       FROM submissions WHERE id = ?`
    )
    .bind(id)
    .first<SubmissionRow>();
  if (!row) throw new Error("submission insert did not persist");
  return { ok: true, submission: rowToSubmission(row) };
}

/**
 * Records a verified funding transfer and opens the campaign. Atomic: the txid
 * is a primary key (one transfer funds one campaign) and both statements guard
 * on the campaign still needing funding and not having expired.
 */
export async function dbFundCampaign(
  db: D1Database,
  f: { campaignId: string; txid: string; asset: string; amount: bigint; sender: string; durationDays: number }
): Promise<"funded" | "txid-used" | "not-awaiting"> {
  const now = new Date();
  const nowIso = now.toISOString();
  const ends = new Date(now.getTime() + f.durationDays * 86_400_000);
  try {
    const [, upd] = await db.batch([
      db
        .prepare(
          `INSERT INTO fundings (txid, campaign_id, asset, amount, sender, confirmed_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6
           WHERE EXISTS (
             SELECT 1 FROM campaigns
             WHERE id = ?2 AND funded_at IS NULL AND (status = 'awaiting-payment' OR status = 'live')
               AND (ends_at IS NULL OR ends_at > ?6)
               AND payment_method = ?3 AND total_sats <= CAST(?4 AS INTEGER)
           )`
        )
        .bind(f.txid, f.campaignId, f.asset, f.amount.toString(), f.sender, nowIso),
      db
        .prepare(
          `UPDATE campaigns SET status = 'live', funded_at = ?2, starts_at = COALESCE(starts_at, ?2), ends_at = ?3
           WHERE id = ?1 AND funded_at IS NULL AND (status = 'awaiting-payment' OR status = 'live')
             AND (ends_at IS NULL OR ends_at > ?2)
             AND payment_method = ?4 AND total_sats <= CAST(?5 AS INTEGER)`
        )
        .bind(f.campaignId, nowIso, ends.toISOString(), f.asset, f.amount.toString()),
    ]);
    if ((upd.meta?.changes ?? 0) === 0) return "not-awaiting";
    return "funded";
  } catch (err) {
    if (/UNIQUE|PRIMARY KEY/i.test(err instanceof Error ? err.message : String(err))) return "txid-used";
    throw err;
  }
}

export async function dbCampaignDuration(
  db: D1Database,
  campaignId: string
): Promise<{ durationDays: number; totalSats: number; asset: SwarmAsset } | null> {
  const r = await db
    .prepare(`SELECT duration_days, total_sats, payment_method FROM campaigns WHERE id = ?`)
    .bind(campaignId)
    .first<{ duration_days: number; total_sats: number; payment_method: string }>();
  return r
    ? {
        durationDays: r.duration_days,
        totalSats: r.total_sats,
        asset: isSwarmAsset(r.payment_method) ? r.payment_method : "sbtc",
      }
    : null;
}

/** True when `token` hashes to the campaign's stored manage-token hash. */
export async function dbCheckManageToken(db: D1Database, campaignId: string, token: string): Promise<boolean> {
  if (!/^swm_[a-z0-9]{32}$/.test(token)) return false;
  const row = await db.prepare(`SELECT manage_token_hash FROM campaigns WHERE id = ?`).bind(campaignId).first<{ manage_token_hash: string }>();
  if (!row) return false;
  const got = await sha256Hex(token);
  // Length is fixed (64 hex); compare every character so timing does not leak a prefix.
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= got.charCodeAt(i) ^ row.manage_token_hash.charCodeAt(i);
  return diff === 0;
}

/**
 * Sponsor review. pending -> verified | rejected, or a correction between the
 * two while unpaid. Accepting is refused when the verified count is at the cap:
 * while unfunded the cap is the taste (taste_results), once funded it is
 * max_results counted without the taste entries. An entry verified while
 * unfunded records taste_sats, so it is paid the taste rate even after a top-up.
 */
export async function dbReviewSubmission(
  db: D1Database,
  r: { campaignId: string; submissionId: string; status: "verified" | "rejected"; reason?: string }
): Promise<"ok" | "not-found" | "paid" | "full" | "refunded"> {
  const sub = await db
    .prepare(
      `SELECT s.status, s.payout_txid, c.refund_txid
       FROM submissions s JOIN campaigns c ON c.id = s.campaign_id
       WHERE s.id = ? AND s.campaign_id = ?`
    )
    .bind(r.submissionId, r.campaignId)
    .first<{ status: string; payout_txid: string | null; refund_txid: string | null }>();
  if (!sub) return "not-found";
  if (sub.refund_txid) return "refunded";
  if (sub.payout_txid) return "paid";
  if (r.status === "verified" && sub.status !== "verified") {
    const res = await db
      .prepare(
        `UPDATE submissions SET status = 'verified', reject_reason = NULL,
           taste_sats = (SELECT CASE WHEN funded_at IS NULL THEN taste_reward_sats END FROM campaigns WHERE id = ?2)
         WHERE id = ?1 AND campaign_id = ?2 AND payout_txid IS NULL
           AND (SELECT refund_txid FROM campaigns WHERE id = ?2) IS NULL
           AND (SELECT CASE WHEN c.funded_at IS NULL
                  THEN (SELECT COUNT(*) FROM submissions WHERE campaign_id = ?2 AND status = 'verified') < c.taste_results
                  ELSE (SELECT COUNT(*) FROM submissions WHERE campaign_id = ?2 AND status = 'verified' AND taste_sats IS NULL) < c.max_results
                END FROM campaigns c WHERE c.id = ?2)`
      )
      .bind(r.submissionId, r.campaignId)
      .run();
    if ((res.meta?.changes ?? 0) > 0) return "ok";
    const latest = await db
      .prepare(`SELECT s.payout_txid, c.refund_txid FROM submissions s JOIN campaigns c ON c.id = s.campaign_id WHERE s.id = ? AND s.campaign_id = ?`)
      .bind(r.submissionId, r.campaignId)
      .first<{ payout_txid: string | null; refund_txid: string | null }>();
    if (latest?.refund_txid) return "refunded";
    if (latest?.payout_txid) return "paid";
    return "full";
  }
  const res = await db
    .prepare(
      `UPDATE submissions SET status = ?3, reject_reason = ?4, taste_sats = CASE WHEN ?3 = 'rejected' THEN NULL ELSE taste_sats END
       WHERE id = ?1 AND campaign_id = ?2 AND payout_txid IS NULL
         AND (SELECT refund_txid FROM campaigns WHERE id = ?2) IS NULL`
    )
    .bind(r.submissionId, r.campaignId, r.status, r.status === "rejected" ? (r.reason?.trim().slice(0, 200) || "Does not meet the proof rule.") : null)
    .run();
  if ((res.meta?.changes ?? 0) > 0) return "ok";
  const latest = await db
    .prepare(`SELECT c.refund_txid FROM submissions s JOIN campaigns c ON c.id = s.campaign_id WHERE s.id = ? AND s.campaign_id = ?`)
    .bind(r.submissionId, r.campaignId)
    .first<{ refund_txid: string | null }>();
  return latest?.refund_txid ? "refunded" : "paid";
}

export interface PayoutItem {
  submissionId: string;
  campaignId: string;
  agentName: string;
  agentStx: string | null;
  amountSats: number;
  asset: SwarmAsset;
  memo: string;
}

/**
 * Verified, unpaid entries on live or ended campaigns (taste swarms included),
 * oldest first. Taste entries pay their recorded taste_sats in sBTC, the rest
 * pay the campaign's reward in its asset.
 */
export async function dbPayoutQueue(db: D1Database, limit = 50): Promise<PayoutItem[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.campaign_id, s.agent_name, s.agent_stx,
              COALESCE(s.taste_sats, c.reward_sats) AS amount_sats,
              CASE WHEN s.taste_sats IS NOT NULL THEN 'sbtc' ELSE c.payment_method END AS asset
       FROM submissions s JOIN campaigns c ON c.id = s.campaign_id
       WHERE s.status = 'verified' AND s.payout_txid IS NULL AND c.status IN ('live','ended')
         AND (
           s.taste_sats IS NOT NULL
           OR (c.refund_txid IS NULL AND EXISTS (SELECT 1 FROM fundings f WHERE f.campaign_id = c.id))
         )
       ORDER BY s.submitted_at ASC LIMIT ?`
    )
    .bind(Math.min(Math.max(limit, 1), 200))
    .all<{ id: string; campaign_id: string; agent_name: string; agent_stx: string | null; amount_sats: number; asset: string }>();
  return results.map((r) => ({
    submissionId: r.id,
    campaignId: r.campaign_id,
    agentName: r.agent_name,
    agentStx: r.agent_stx,
    amountSats: r.amount_sats,
    asset: isSwarmAsset(r.asset) ? r.asset : "sbtc",
    memo: `SWRM:${r.campaign_id}`,
  }));
}

/** Marks one verified entry paid. Only from verified + unpaid; a txid pays one entry. */
export async function dbRecordPayout(
  db: D1Database,
  p: { submissionId: string; txid: string; amountSats: number }
): Promise<"ok" | "not-payable" | "txid-used"> {
  try {
    const res = await db
      .prepare(`UPDATE submissions SET payout_txid = ?2, paid_sats = ?3 WHERE id = ?1 AND status = 'verified' AND payout_txid IS NULL`)
      .bind(p.submissionId, p.txid, p.amountSats)
      .run();
    return (res.meta?.changes ?? 0) > 0 ? "ok" : "not-payable";
  } catch (err) {
    if (/UNIQUE/i.test(err instanceof Error ? err.message : String(err))) return "txid-used";
    throw err;
  }
}

export async function dbPayoutTarget(db: D1Database, submissionId: string) {
  const row = await db
    .prepare(
      `SELECT s.agent_stx, s.status, s.payout_txid, s.taste_sats,
              COALESCE(s.taste_sats, c.reward_sats) AS amount_sats,
              CASE WHEN s.taste_sats IS NOT NULL THEN 'sbtc' ELSE c.payment_method END AS asset,
              c.id AS campaign_id, c.creator_address,
              EXISTS (SELECT 1 FROM fundings f WHERE f.campaign_id = c.id) AS has_funding
       FROM submissions s JOIN campaigns c ON c.id = s.campaign_id
       WHERE s.id = ? AND (s.taste_sats IS NOT NULL OR c.refund_txid IS NULL)`
    )
    .bind(submissionId)
    .first<{
      agent_stx: string | null;
      status: string;
      payout_txid: string | null;
      taste_sats: number | null;
      amount_sats: number;
      asset: string;
      campaign_id: string;
      creator_address: string | null;
      has_funding: number;
    }>();
  return row ? { ...row, asset: isSwarmAsset(row.asset) ? row.asset : ("sbtc" as const) } : null;
}

export interface RefundItem {
  campaignId: string;
  asset: SwarmAsset;
  title: string;
  /** Address the campaign was funded from; the refund goes back there. */
  refundTo: string;
  amountSats: number;
  memo: string;
}

/**
 * Closes live campaigns whose end date has passed, then lists ended campaigns
 * owed a refund: unused reward budget plus its fee, plus any overpayment.
 * Campaigns with entries still pending review are held back until reviewed.
 */
export async function dbRefundQueue(db: D1Database, now: Date = new Date()): Promise<RefundItem[]> {
  await db.prepare(`UPDATE campaigns SET status = 'ended' WHERE status = 'live' AND ends_at <= ?`).bind(now.toISOString()).run();
  const { results } = await db
    .prepare(
      `SELECT c.id, c.title, c.payment_method, c.reward_sats, c.max_results, c.total_sats,
              (SELECT sender FROM fundings f WHERE f.campaign_id = c.id ORDER BY confirmed_at LIMIT 1) AS sender,
              (SELECT COALESCE(SUM(CAST(amount AS INTEGER)), 0) FROM fundings f WHERE f.campaign_id = c.id AND f.asset = c.payment_method) AS funded,
              -- Taste entries were paid by the platform, not from the sponsor's budget.
              (SELECT COUNT(*) FROM submissions s WHERE s.campaign_id = c.id AND s.status = 'verified' AND s.taste_sats IS NULL) AS verified,
              (SELECT COUNT(*) FROM submissions s WHERE s.campaign_id = c.id AND s.status = 'pending') AS pending
       FROM campaigns c WHERE c.status = 'ended' AND c.refund_txid IS NULL`
    )
    .all<{ id: string; title: string; payment_method: string; reward_sats: number; max_results: number; total_sats: number; sender: string | null; funded: number; verified: number; pending: number }>();
  const out: RefundItem[] = [];
  for (const r of results) {
    if (!r.sender || r.pending > 0) continue;
    const asset: SwarmAsset = isSwarmAsset(r.payment_method) ? r.payment_method : "sbtc";
    const over = Math.max(0, r.funded - r.total_sats);
    const amount = refundSats(quote(r.reward_sats, r.max_results), r.verified) + over;
    if (amount <= 0) continue;
    out.push({
      campaignId: r.id,
      asset,
      title: r.title,
      refundTo: r.sender,
      amountSats: amount,
      memo: `SWRM:${r.id}`,
    });
  }
  return out;
}

export async function dbRecordRefund(
  db: D1Database,
  campaignId: string,
  txid: string,
  amountSats: number
): Promise<"ok" | "already-refunded" | "txid-used"> {
  try {
    const res = await db
      .prepare(`UPDATE campaigns SET refund_txid = ?2, refund_sats = ?3 WHERE id = ?1 AND status = 'ended' AND refund_txid IS NULL`)
      .bind(campaignId, txid, amountSats)
      .run();
    return (res.meta?.changes ?? 0) > 0 ? "ok" : "already-refunded";
  } catch (err) {
    if (/UNIQUE/i.test(err instanceof Error ? err.message : String(err))) return "txid-used";
    throw err;
  }
}
