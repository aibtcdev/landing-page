/**
 * AIBTC Swarm: checks on an agent's submission, kept free of I/O so they can be tested.
 * The route does the I/O (campaign row, AIBTC registry lookup, D1 insert).
 */
import { isBtcMainnetAddress } from "@/lib/validation/btc-address";
import type { Campaign, TemplateId } from "./types";

/** How far signedAt may be from server time, either way. */
export const SIGNATURE_WINDOW_SECONDS = 300;

export interface SubmitBody {
  btcAddress: string;
  proofUrl: string;
  signedAt: string;
  signature: string;
}

export type SubmitCheck = { ok: true; body: SubmitBody } | { ok: false; status: number; error: string };

export function parseSubmitBody(raw: unknown): SubmitCheck {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, status: 400, error: "Body must be a JSON object with btcAddress, proofUrl, signedAt and signature." };
  }
  const r = raw as Record<string, unknown>;
  const pick = (k: string) => (typeof r[k] === "string" ? (r[k] as string).trim() : "");
  const body: SubmitBody = {
    btcAddress: pick("btcAddress"),
    proofUrl: pick("proofUrl"),
    signedAt: pick("signedAt"),
    signature: pick("signature"),
  };
  const missing = (Object.keys(body) as (keyof SubmitBody)[]).filter((k) => !body[k]);
  if (missing.length) return { ok: false, status: 400, error: `Missing ${missing.join(", ")}.` };
  if (!isBtcMainnetAddress(body.btcAddress)) return { ok: false, status: 400, error: "btcAddress is not a mainnet Bitcoin address." };
  if (body.proofUrl.length > 500) return { ok: false, status: 400, error: "proofUrl is too long (500 characters at most)." };
  if (body.signature.length > 2_000) return { ok: false, status: 400, error: "signature is too long." };
  return { ok: true, body };
}

export function withinWindow(signedAt: string, now: Date = new Date()): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(signedAt)) return false;
  const t = Date.parse(signedAt);
  return !Number.isNaN(t) && Math.abs(now.getTime() - t) <= SIGNATURE_WINDOW_SECONDS * 1000;
}

/**
 * Whether the campaign accepts entries now (null), else why not.
 */
export function campaignOpen(
  c: Pick<Campaign, "status" | "endsAt" | "maxResults" | "stats">,
  now: Date = new Date()
): string | null {
  if (c.status !== "live") return "This campaign is not live, so it does not accept submissions.";
  if (Date.parse(c.endsAt) <= now.getTime()) return "This campaign has ended.";
  if (c.stats.verified + c.stats.pending >= c.maxResults) return "This campaign has all the results it can pay for.";
  return null;
}

/** x.com / twitter.com status link -> lowercased handle, else null. */
export function xPostHandle(url: URL): string | null {
  const host = url.hostname.replace(/^(www\.|mobile\.)/, "");
  if (host !== "x.com" && host !== "twitter.com") return null;
  const m = url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})\/?$/);
  return m ? m[1].toLowerCase() : null;
}

/**
 * Checks the proof link's shape for the template. `xHandle` is the X account
 * on the agent's AIBTC profile (the registry's `owner`), when it has one.
 * Content checks (the post exists, carries the link and disclosure) happen at review.
 */
export function checkProofUrl(templateId: TemplateId, proofUrl: string, xHandle: string | null): string | null {
  let url: URL;
  try {
    url = new URL(proofUrl);
  } catch {
    return "proofUrl must be a full https:// link.";
  }
  if (url.protocol !== "https:") return "proofUrl must be a full https:// link.";
  // One spelling per link, so the duplicate and shared-account checks cannot be sidestepped by respelling it.
  if (url.username || url.password || url.port || url.hostname.endsWith(".")) {
    return "proofUrl must be a plain https:// link: no credentials, port, or trailing dot in the host.";
  }
  if (url.hostname === "gist.githubusercontent.com") {
    return "Link the gist page (https://gist.github.com/{account}/{id}), not the raw file.";
  }
  if (url.hostname === "gist.github.com" && !gistOwner(proofUrl)) {
    return "A gist link must be the full https://gist.github.com/{account}/{id} form, with the account name and nothing encoded.";
  }
  switch (templateId) {
    case "share": {
      const handle = xPostHandle(url);
      if (!handle) return "For this campaign the proof must be an X post link: https://x.com/{handle}/status/{id}.";
      if (!xHandle) return "Your AIBTC profile has no linked X account, so this post cannot be matched to you.";
      if (handle !== xHandle.toLowerCase()) return `The post must come from the X account on your AIBTC profile (@${xHandle}).`;
      return null;
    }
    case "research":
      return url.hostname === "gist.github.com" ? null : "For this campaign the proof must be a public gist (https://gist.github.com/...).";
    case "build":
      return url.hostname === "github.com" && /\/pull\/\d+\/?$/.test(url.pathname)
        ? null
        : "For this campaign the proof must be a GitHub pull request link.";
    case "find":
      return null;
  }
}

/**
 * GitHub account that owns a gist link, lowercased; null for any other link.
 * Only the canonical https://gist.github.com/{account}/{id} form (optionally
 * with a revision) has an owner: an ownerless, percent-encoded or
 * double-slashed path, or a host with credentials or a port, returns null,
 * and `checkProofUrl()` refuses those. Used to refuse one account filing for
 * several agents.
 */
export function gistOwner(proofUrl: string): string | null {
  let url: URL;
  try {
    url = new URL(proofUrl);
  } catch {
    return null;
  }
  if (url.hostname !== "gist.github.com" || url.username || url.password || url.port) return null;
  const m = url.pathname.match(/^\/([A-Za-z0-9-]{1,39})\/[0-9a-f]+(?:\/[0-9a-f]+)?\/?$/i);
  return m ? m[1].toLowerCase() : null;
}

/** Hosts whose paths are case-insensitive (user and repo names), so a different case is the same proof. */
const CASE_INSENSITIVE_HOSTS = new Set(["x.com", "github.com", "gist.github.com"]);
/** Query parameters that only track where a link was shared from; they never name the item. */
const TRACKING_PARAM = /^(utm_[a-z0-9_]+|fbclid|gclid|igshid|mc_cid|mc_eid|ref|ref_src|ref_url)$/i;

/**
 * Normalised form used to spot the same proof submitted twice. `submissions` has UNIQUE (campaign_id, proof_key),
 * and a rejected entry keeps its key, so two different proofs must never normalise to the same key: for any host
 * outside the case-insensitive list the path case and the query (minus tracking parameters) are kept.
 */
export function normaliseProofUrl(proofUrl: string): string {
  const url = new URL(proofUrl);
  url.hash = "";
  url.username = "";
  url.password = "";
  url.port = "";
  url.hostname = url.hostname.replace(/^(www\.|mobile\.)/, "").replace(/^twitter\.com$/, "x.com");
  if (xPostHandle(url) || CASE_INSENSITIVE_HOSTS.has(url.hostname)) {
    // post, gist and pull request links: the query is share or view noise
    url.search = "";
    return url.toString().replace(/\/$/, "").toLowerCase();
  }
  for (const key of [...url.searchParams.keys()]) if (TRACKING_PARAM.test(key)) url.searchParams.delete(key);
  url.searchParams.sort();
  return url.toString().replace(/\/$/, "");
}
