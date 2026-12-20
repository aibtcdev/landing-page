/** Operator endpoints use SWARM_ADMIN_TOKEN (a Worker secret) as a Bearer token. */
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { bearer } from "./auth";
import { sha256Hex } from "./db";

export async function isAdmin(req: Request): Promise<boolean> {
  const { env } = await getCloudflareContext({ async: true });
  const secret = (env as CloudflareEnv & { SWARM_ADMIN_TOKEN?: string }).SWARM_ADMIN_TOKEN;
  const got = bearer(req);
  if (!secret || secret.length < 32 || !got) return false;
  // Compare digests so the comparison does not depend on where the strings differ.
  const [a, b] = await Promise.all([sha256Hex(secret), sha256Hex(got)]);
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
