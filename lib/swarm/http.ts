/** AIBTC Swarm: small request helpers shared by the API routes. */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { NextResponse } from "next/server";

/**
 * Reads a JSON object body of at most `maxBytes`. On failure returns the
 * 413/400 response to send back.
 */
export async function readJsonObject(
  req: Request,
  maxBytes: number
): Promise<{ ok: true; body: Record<string, unknown> } | { ok: false; response: NextResponse }> {
  const raw = await req.text();
  if (raw.length > maxBytes) return { ok: false, response: NextResponse.json({ error: "Request body too large." }, { status: 413 }) };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, response: NextResponse.json({ error: "Body must be a JSON object." }, { status: 400 }) };
  }
  return { ok: true, body: parsed as Record<string, unknown> };
}

/** String field from a parsed body: strings as-is, numbers as text, else "". */
export function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

/**
 * Applies `RATE_LIMIT_MUTATING` keyed by `{prefix}:{ip}` when bound.
 * Returns a 429 NextResponse with Retry-After when exceeded, else null.
 */
export async function limitSwarmWrite(req: Request, prefix: string): Promise<NextResponse | null> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    if (!env.RATE_LIMIT_MUTATING) return null;
    const ip =
      req.headers.get("cf-connecting-ip") ??
      req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
      "unknown";
    const { success } = await env.RATE_LIMIT_MUTATING.limit({ key: `${prefix}:${ip}` });
    if (!success) {
      return NextResponse.json(
        { error: "Too many requests. Please wait a minute and try again." },
        { status: 429, headers: { "Retry-After": "60" } }
      );
    }
  } catch {
    // Outside Worker context (unit tests) or binding unavailable — allow.
  }
  return null;
}
