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

/** oEmbed html -> plain text of the post (tags stripped, entities decoded). */
export function postText(html: string): string {
  const body = html.replace(/&mdash;[\s\S]*$/, ""); // drop the "— name (@handle) date" footer
  return body
    .replace(/<a [^>]*>([\s\S]*?)<\/a>/gi, " $1 ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function checkXPost(o: OEmbed, expectedHandle: string, requiredHost: string | null): string[] {
  const problems: string[] = [];
  const author = o.author_url?.match(/^https:\/\/(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/?$/)?.[1];
  if (!author || author.toLowerCase() !== expectedHandle.toLowerCase()) {
    problems.push(`The post is by @${author ?? "unknown"}, not @${expectedHandle}.`);
  }
  const text = postText(o.html ?? "");
  const lower = text.toLowerCase();
  const host = requiredHost?.toLowerCase().replace(/^www\./, "");
  if (host && !lower.includes(host)) problems.push(`The post must link to ${host}.`);
  if (!/(^|[^a-z0-9_])#ad([^a-z0-9_]|$)/i.test(text) && !/\bsponsored\b/i.test(text)) {
    problems.push('The post must carry a paid-post disclosure: "#ad" or "Sponsored".');
  }
  return problems;
}
