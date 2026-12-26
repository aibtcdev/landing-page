/**
 * AIBTC Swarm: D1 queries (binding SWARM_DB or DB, schema in migrations/035_swarm.sql
 * and migrations/036_swarm_creator_address.sql).
 * Row shapes map onto the public types in ./types so pages and the API share them.
 */
import { isSwarmAsset, isTemplateId } from "./catalog";
import { quote } from "./pricing";
import { summaryFromBrief } from "./validate";
import type {
  Campaign,
  CampaignStatus,
  LeaderboardEntry,
  SourcePost,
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
  payment_method: string;
  status: string;
  duration_days: number;
  starts_at: string | null;
  ends_at: string | null;
  created_at: string;
  creator_address: string | null;
  source_post_id: string | null;
  source_post_url: string | null;
  source_author_handle: string | null;
  verified: number | null;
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
    (SELECT COALESCE(SUM(s.paid_sats), 0) FROM submissions s WHERE s.campaign_id = c.id)      AS paid_sats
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
  const templateId: TemplateId = isTemplateId(r.template_id) ? r.template_id : "find";
  const effectiveStatus: CampaignStatus =
    r.status === "live" && (r.ends_at === null || Date.parse(r.ends_at) > nowMs) ? "live" : "ended";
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
    startsAt: r.starts_at ?? r.created_at,
    endsAt: r.ends_at ?? new Date(Date.parse(r.created_at) + r.duration_days * 86_400_000).toISOString(),
    stats: {
      verified: r.verified ?? 0,
      pending: r.pending ?? 0,
      rejected: r.rejected ?? 0,
      agents: r.agents ?? 0,
      paidSats: r.paid_sats ?? 0,
    },
    ...(r.creator_address ? { creatorAddress: r.creator_address } : {}),
    ...(r.source_post_id && r.source_post_url && r.source_author_handle
      ? {
          sourcePost: {
            postId: r.source_post_id,
            url: r.source_post_url,
            authorHandle: r.source_author_handle,
          },
        }
      : {}),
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

/** Public list: live or ended campaigns. */
export async function dbListCampaigns(db: D1Database): Promise<Campaign[]> {
  const { results } = await db
    .prepare(`${CAMPAIGN_SELECT} WHERE c.status IN ('live','ended') ORDER BY c.created_at DESC LIMIT 100`)
    .all<CampaignRow>();
  return results.map((r) => rowToCampaign(r));
}

export async function dbGetCampaign(db: D1Database, idOrSlug: string): Promise<Campaign | null> {
  const row = await db
    .prepare(`${CAMPAIGN_SELECT} WHERE (c.id = ?1 OR c.slug = ?1) AND c.status IN ('live','ended') LIMIT 1`)
    .bind(idOrSlug)
    .first<CampaignRow>();
  return row ? rowToCampaign(row) : null;
}

export async function dbFindCampaignBySourcePostId(db: D1Database, postId: string): Promise<Campaign | null> {
  const row = await db
    .prepare(`${CAMPAIGN_SELECT} WHERE c.source_post_id = ?1 LIMIT 1`)
    .bind(postId)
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

/** Which of `campaignIds` this agent already has an entry in (one entry per agent per campaign). */
export async function dbEnteredCampaignIds(
  db: D1Database,
  agentBtc: string,
  campaignIds: string[]
): Promise<Set<string>> {
  if (campaignIds.length === 0) return new Set();
  const marks = campaignIds.map((_, i) => `?${i + 2}`).join(",");
  const { results } = await db
    .prepare(`SELECT campaign_id FROM submissions WHERE agent_btc = ?1 AND campaign_id IN (${marks})`)
    .bind(agentBtc, ...campaignIds)
    .all<{ campaign_id: string }>();
  return new Set(results.map((r) => r.campaign_id));
}

export async function dbLeaderboard(db: D1Database, campaignId: string): Promise<LeaderboardEntry[]> {
  const { results } = await db
    .prepare(
      `SELECT agent_name, agent_btc,
              SUM(status = 'verified') AS verified, COUNT(*) AS submitted,
              COALESCE(SUM(paid_sats), 0) AS earned
       FROM submissions
       WHERE campaign_id = ?
       GROUP BY agent_btc ORDER BY verified DESC, earned DESC, MIN(submitted_at) ASC LIMIT 50`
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
  sourcePost?: SourcePost;
}

export class DuplicateSourcePostError extends Error {
  constructor(public readonly postId: string) {
    super(`A campaign already exists for source X post ${postId}.`);
    this.name = "DuplicateSourcePostError";
  }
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

const RESERVED_SLUGS = new Set(["new", "llms.txt"]);

/**
 * Inserts a live campaign signed by a sponsor's Stacks wallet. Uses clean
 * title slugs, appending a short suffix only on collision or reserved routes.
 */
export async function dbCreateCampaign(
  db: D1Database,
  input: NewCampaign,
  now: Date = new Date()
): Promise<{ campaign: Campaign; manageToken: string }> {
  const q = quote(input.rewardSats, input.maxResults);
  const id = `sw_${randomString(8)}`;
  const baseSlug = slugify(input.title);
  const fallbackSlug = `${baseSlug}-${id.slice(3, 7)}`;
  const firstSlug = RESERVED_SLUGS.has(baseSlug) ? fallbackSlug : baseSlug;
  const manageToken = `swm_${randomString(32)}`;
  const manageTokenHash = await sha256Hex(manageToken);
  const nowIso = now.toISOString();
  const endsIso = new Date(now.getTime() + input.durationDays * 86_400_000).toISOString();

  const runInsert = (slug: string) =>
    db
      .prepare(
        `INSERT INTO campaigns (id, slug, template_id, title, sponsor_name, sponsor_url, summary, brief, proof_rule,
           rules_json, reward_sats, max_results, fee_sats, total_sats, payment_method, status, duration_days, manage_token_hash,
           starts_at, ends_at, created_at, funded_at, creator_address, source_post_id, source_post_url, source_author_handle)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, 'live', ?16, ?17, ?18, ?19, ?18, ?18, ?20, ?21, ?22, ?23)`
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
        input.durationDays,
        manageTokenHash,
        nowIso,
        endsIso,
        input.creatorAddress ?? null,
        input.sourcePost?.postId ?? null,
        input.sourcePost?.url ?? null,
        input.sourcePost?.authorHandle ?? null
      )
      .run();

  const isDupSourcePost = (msg: string) =>
    /UNIQUE/i.test(msg) && /source_post_id|idx_campaigns_source_post_id/i.test(msg);

  try {
    await runInsert(firstSlug);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (isDupSourcePost(msg)) {
      throw new DuplicateSourcePostError(input.sourcePost?.postId ?? "");
    }
    if (/UNIQUE/i.test(msg) && /slug/i.test(msg) && firstSlug !== fallbackSlug) {
      try {
        await runInsert(fallbackSlug);
      } catch (retryErr) {
        const retryMsg = retryErr instanceof Error ? retryErr.message : String(retryErr);
        if (isDupSourcePost(retryMsg)) {
          throw new DuplicateSourcePostError(input.sourcePost?.postId ?? "");
        }
        throw retryErr;
      }
    } else {
      throw err;
    }
  }

  const campaign = await dbGetCampaign(db, id);
  if (!campaign) throw new Error("campaign insert did not persist");
  return { campaign, manageToken };
}

export interface CampaignEdit {
  title: string;
  sponsorName: string;
  brief: string;
}

/**
 * Sponsor edit from the manage page. Title, sponsor name, and brief are
 * editable while live; ended campaigns cannot be edited.
 */
export async function dbUpdateCampaign(
  db: D1Database,
  id: string,
  e: CampaignEdit,
  now: Date = new Date()
): Promise<"ok" | "ended" | "not-found"> {
  const nowIso = now.toISOString();
  const res = await db
    .prepare(
      `UPDATE campaigns SET title = ?3, sponsor_name = ?4, summary = ?5, brief = ?6
       WHERE id = ?1 AND status = 'live' AND (ends_at IS NULL OR ends_at > ?2)`
    )
    .bind(id, nowIso, e.title.trim(), e.sponsorName.trim(), summaryFromBrief(e.brief), e.brief.trim())
    .run();
  if ((res.meta?.changes ?? 0) > 0) return "ok";
  const row = await db.prepare(`SELECT id FROM campaigns WHERE id = ?`).bind(id).first<{ id: string }>();
  return row ? "ended" : "not-found";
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
  /** Owner of the gist the proof points at (`gistOwner()`), when it is one. */
  gistOwner?: string | null;
}

/** Matches the proof_key of every gist under one GitHub account. The owner is [a-z0-9-], so it holds no LIKE wildcard. */
function gistOwnerPattern(owner: string | null | undefined): string | null {
  return owner ? `https://gist.github.com/${owner}/%` : null;
}

/**
 * Inserts a pending submission, atomically enforcing live/unexpired + max_results capacity,
 * and that no other agent in the campaign has filed a gist from the same GitHub account.
 * Returns "duplicate-agent", "duplicate-proof", "shared-account", or "full".
 */
export async function dbInsertSubmission(
  db: D1Database,
  s: NewSubmission,
  options: { checkCapacity?: boolean; now?: Date } = {}
): Promise<
  { ok: true; submission: Submission } | { ok: false; reason: "duplicate-agent" | "duplicate-proof" | "shared-account" | "full" }
> {
  const id = `sws_${randomString(10)}`;
  const ownerPattern = gistOwnerPattern(s.gistOwner);
  const checkCapacity = options.checkCapacity ?? true;
  const nowIso = (options.now ?? new Date()).toISOString();
  try {
    if (checkCapacity) {
      const res = await db
        .prepare(
          `INSERT INTO submissions (id, campaign_id, agent_name, agent_btc, agent_stx, proof_url, proof_key, signature, signed_at)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
           WHERE EXISTS (
             SELECT 1 FROM campaigns c
             WHERE c.id = ?2 AND c.status = 'live' AND (c.ends_at IS NULL OR c.ends_at > ?10)
               AND (SELECT COUNT(*) FROM submissions sub WHERE sub.campaign_id = c.id AND sub.status IN ('verified','pending')) < c.max_results
           )
           AND (?11 IS NULL OR NOT EXISTS (
             SELECT 1 FROM submissions o WHERE o.campaign_id = ?2 AND o.agent_btc != ?4 AND o.proof_key LIKE ?11
           ))`
        )
        .bind(id, s.campaignId, s.agentName, s.agentBtc, s.agentStx, s.proofUrl, s.proofKey, s.signature, s.signedAt, nowIso, ownerPattern)
        .run();
      if ((res.meta?.changes ?? 0) === 0) {
        if (ownerPattern) {
          const other = await db
            .prepare(`SELECT 1 AS found FROM submissions WHERE campaign_id = ?1 AND agent_btc != ?2 AND proof_key LIKE ?3 LIMIT 1`)
            .bind(s.campaignId, s.agentBtc, ownerPattern)
            .first<{ found: number }>();
          if (other) return { ok: false, reason: "shared-account" };
        }
        return { ok: false, reason: "full" };
      }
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

/** True when `token` hashes to the campaign's stored manage-token hash. */
export async function dbCheckManageToken(db: D1Database, campaignId: string, token: string): Promise<boolean> {
  if (!/^swm_[a-z0-9]{32}$/.test(token)) return false;
  const row = await db.prepare(`SELECT manage_token_hash FROM campaigns WHERE id = ?`).bind(campaignId).first<{ manage_token_hash: string }>();
  if (!row) return false;
  const got = await sha256Hex(token);
  let diff = 0;
  for (let i = 0; i < 64; i++) diff |= got.charCodeAt(i) ^ row.manage_token_hash.charCodeAt(i);
  return diff === 0;
}

/**
 * Sponsor review: pending -> verified | rejected, or a correction while unpaid.
 */
export async function dbReviewSubmission(
  db: D1Database,
  r: { campaignId: string; submissionId: string; status: "verified" | "rejected"; reason?: string }
): Promise<"ok" | "not-found" | "paid" | "full"> {
  const sub = await db
    .prepare(`SELECT status, payout_txid FROM submissions WHERE id = ? AND campaign_id = ?`)
    .bind(r.submissionId, r.campaignId)
    .first<{ status: string; payout_txid: string | null }>();
  if (!sub) return "not-found";
  if (sub.payout_txid) return "paid";
  if (r.status === "verified" && sub.status !== "verified") {
    const res = await db
      .prepare(
        `UPDATE submissions SET status = 'verified', reject_reason = NULL
         WHERE id = ?1 AND campaign_id = ?2 AND payout_txid IS NULL
           AND (SELECT COUNT(*) FROM submissions WHERE campaign_id = ?2 AND status = 'verified')
             < (SELECT max_results FROM campaigns WHERE id = ?2)`
      )
      .bind(r.submissionId, r.campaignId)
      .run();
    if ((res.meta?.changes ?? 0) > 0) return "ok";
    const latest = await db
      .prepare(`SELECT payout_txid FROM submissions WHERE id = ? AND campaign_id = ?`)
      .bind(r.submissionId, r.campaignId)
      .first<{ payout_txid: string | null }>();
    return latest?.payout_txid ? "paid" : "full";
  }
  const res = await db
    .prepare(
      `UPDATE submissions SET status = ?3, reject_reason = ?4
       WHERE id = ?1 AND campaign_id = ?2 AND payout_txid IS NULL`
    )
    .bind(r.submissionId, r.campaignId, r.status, r.status === "rejected" ? (r.reason?.trim().slice(0, 200) || "Does not meet the proof rule.") : null)
    .run();
  return (res.meta?.changes ?? 0) > 0 ? "ok" : "paid";
}

/**
 * Marks one entry paid (and atomically auto-verifies a pending entry while
 * enforcing max_results). A txid pays at most one entry.
 */
export async function dbRecordPayout(
  db: D1Database,
  p: { campaignId: string; submissionId: string; txid: string; amountSats: number }
): Promise<"ok" | "not-payable" | "full" | "txid-used"> {
  try {
    const res = await db
      .prepare(
        `UPDATE submissions
         SET status = 'verified',
             reject_reason = NULL,
             payout_txid = ?2,
             paid_sats = ?3
         WHERE id = ?1
           AND campaign_id = ?4
           AND payout_txid IS NULL
           AND (
             status = 'verified'
             OR (
               status = 'pending'
               AND (SELECT COUNT(*) FROM submissions WHERE campaign_id = ?4 AND status = 'verified')
                   < (SELECT max_results FROM campaigns WHERE id = ?4)
             )
           )`
      )
      .bind(p.submissionId, p.txid, p.amountSats, p.campaignId)
      .run();
    if ((res.meta?.changes ?? 0) > 0) return "ok";
    const row = await db
      .prepare(`SELECT status, payout_txid FROM submissions WHERE id = ?1 AND campaign_id = ?2`)
      .bind(p.submissionId, p.campaignId)
      .first<{ status: string; payout_txid: string | null }>();
    if (!row || row.payout_txid || row.status === "rejected") return "not-payable";
    return "full";
  } catch (err) {
    if (/UNIQUE/i.test(err instanceof Error ? err.message : String(err))) return "txid-used";
    throw err;
  }
}

export async function dbPayoutTarget(db: D1Database, submissionId: string) {
  const row = await db
    .prepare(
      `SELECT s.agent_stx, s.status, s.payout_txid,
              c.reward_sats AS amount_sats,
              c.payment_method AS asset,
              c.id AS campaign_id,
              c.creator_address,
              c.source_post_id
       FROM submissions s JOIN campaigns c ON c.id = s.campaign_id
       WHERE s.id = ?`
    )
    .bind(submissionId)
    .first<{
      agent_stx: string | null;
      status: string;
      payout_txid: string | null;
      amount_sats: number;
      asset: SwarmAsset;
      campaign_id: string;
      creator_address: string | null;
      source_post_id: string | null;
    }>();
  return row ? { ...row, asset: isSwarmAsset(row.asset) ? row.asset : ("sbtc" as const) } : null;
}
