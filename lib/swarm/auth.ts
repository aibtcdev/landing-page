/** "Authorization: Bearer swm_..." -> the token, else "". */
export function bearer(req: Request): string {
  const h = req.headers.get("authorization") ?? "";
  return h.startsWith("Bearer ") ? h.slice(7).trim() : "";
}

export type BotAuthResult =
  | { provided: false }
  | { provided: true; ok: true }
  | { provided: true; ok: false; status: 401 | 503; error: string };

/**
 * Verifies a Bearer secret for trusted bot/agent swarm creation in constant time
 * using Web Crypto HMAC-SHA256. Returns `{ provided: false }` when no Bearer token
 * is sent so callers can fall back to Stacks wallet signature verification.
 */
export async function verifyBotBearer(
  req: Request,
  expectedSecret: string | undefined
): Promise<BotAuthResult> {
  const token = bearer(req);
  if (!token) return { provided: false };
  if (!expectedSecret) {
    return {
      provided: true,
      ok: false,
      status: 503,
      error: "Bot launch is not configured on this deployment.",
    };
  }

  const encoder = new TextEncoder();
  const hmacKey = await crypto.subtle.importKey(
    "raw",
    encoder.encode("swarm-bot-auth"),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"]
  );
  const [hmacA, hmacB] = await Promise.all([
    crypto.subtle.sign("HMAC", hmacKey, encoder.encode(token)),
    crypto.subtle.sign("HMAC", hmacKey, encoder.encode(expectedSecret)),
  ]);
  const bytesA = new Uint8Array(hmacA);
  const bytesB = new Uint8Array(hmacB);
  let diff = bytesA.length ^ bytesB.length;
  for (let i = 0; i < bytesA.length; i++) diff |= bytesA[i] ^ bytesB[i];
  if (diff !== 0) {
    return { provided: true, ok: false, status: 401, error: "Invalid bot API key." };
  }
  return { provided: true, ok: true };
}
