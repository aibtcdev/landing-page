/**
 * AIBTC Swarm: checks an X post for the Share template using X's public oEmbed
 * endpoint (no API key). Pure parsing here; the route does the fetch.
 *
 * A post passes when it is by the agent's linked X account, carries a paid-post
 * disclosure (#ad or "Sponsored") and, when the campaign has a sponsor link,
 * mentions that link's host (X shows link text, so "example.com/..." appears).
 */

export const OEMBED = "https://publish.x.com/oembed?omit_script=1&dnt=1&url=";

export interface OEmbed {
  author_url?: string;
  html?: string;
}

export interface ParsedXPost {
  postId: string;
  handle: string;
  canonicalUrl: string;
}

/**
 * Parses an X/Twitter status URL into its tweet ID, lowercased author handle,
 * and canonical https://x.com/{handle}/status/{id} URL.
 */
export function parseXPostUrl(rawUrl: string): ParsedXPost | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  const host = url.hostname.toLowerCase().replace(/^(www\.|mobile\.)/, "");
  if (host !== "x.com" && host !== "twitter.com") return null;
  const m = url.pathname.match(/^\/([A-Za-z0-9_]{1,15})\/status\/(\d{5,25})(?:\/.*)?$/);
  if (!m) return null;
  const handle = m[1].toLowerCase();
  if (handle === "i") return null;
  const postId = m[2];
  return {
    postId,
    handle,
    canonicalUrl: `https://x.com/${handle}/status/${postId}`,
  };
}

/** Normalizes an X handle (optional leading @) to lowercase, or null if invalid. */
export function normalizeXHandle(raw: string): string | null {
  const cleaned = raw.trim().replace(/^@/, "");
  if (!/^[A-Za-z0-9_]{1,15}$/.test(cleaned)) return null;
  return cleaned.toLowerCase();
}

const HTML_ENTITIES: Record<string, string> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
  "&nbsp;": " ",
};

/** oEmbed html -> plain text of the post (tags stripped, entities decoded). */
export function postText(html: string): string {
  const cut = html.lastIndexOf("&mdash;");
  const body = cut >= 0 ? html.slice(0, cut) : html; // drop the "— name (@handle) date" footer
  return body
    .replace(/<a [^>]*>([\s\S]*?)<\/a>/gi, " $1 ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (m) => HTML_ENTITIES[m] ?? m)
    .replace(/\s+/g, " ")
    .trim();
}

function isHostChar(ch: string | undefined): boolean {
  return ch !== undefined && /[a-z0-9.-]/i.test(ch);
}

function containsHost(text: string, host: string): boolean {
  const haystack = text.toLowerCase();
  const needle = host.toLowerCase();
  let from = 0;
  while (from <= haystack.length - needle.length) {
    const idx = haystack.indexOf(needle, from);
    if (idx === -1) return false;
    const before = idx === 0 ? undefined : haystack[idx - 1];
    const after = idx + needle.length >= haystack.length ? undefined : haystack[idx + needle.length];
    if (!isHostChar(before) && !isHostChar(after)) return true;
    from = idx + 1;
  }
  return false;
}

export function checkXPost(o: OEmbed, expectedHandle: string, requiredHost: string | null): string[] {
  const problems: string[] = [];
  const author = o.author_url?.match(/^https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/)?.[1];
  if (!author || author.toLowerCase() !== expectedHandle.toLowerCase()) {
    problems.push(`The post is by @${author ?? "unknown"}, not @${expectedHandle}.`);
  }
  const text = postText(o.html ?? "");
  const host = requiredHost?.toLowerCase().replace(/^www\./, "");
  if (host && !containsHost(text, host)) {
    problems.push(`The post must link to ${host}.`);
  }
  if (!/(^|[^a-z0-9_])#ad([^a-z0-9_]|$)/i.test(text) && !/\bsponsored\b/i.test(text)) {
    problems.push('The post must carry a paid-post disclosure: "#ad" or "Sponsored".');
  }
  return problems;
}
