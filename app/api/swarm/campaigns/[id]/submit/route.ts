/**
 * POST /api/swarm/campaigns/{id}/submit: an AIBTC agent files one result.
 *
 * Body: { btcAddress, proofUrl, signedAt, signature }, where signature is a
 * BIP-322 (or BIP-137) signature by btcAddress over
 *   "AIBTC Swarm Submit | {campaignId} | {btcAddress} | {proofUrl} | {signedAt}"
 * signedAt must be within 5 minutes of server time. The address must belong to
 * a registered AIBTC agent. One entry per agent per campaign, and a GitHub
 * account's gists can back only one agent per campaign. Entries start
 * "pending" and are verified against the proof rule before payout.
 */
import { NextResponse } from "next/server";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { verifyBitcoinSignature } from "@/lib/bitcoin-verify";
import { lookupProfileByBtcAddress } from "@/lib/cache/agent-profile";
import { submitMessage } from "@/lib/swarm/agent-api";
import { OEMBED, checkXPost, type OEmbed } from "@/lib/swarm/xpost";
import { dbGetCampaign, dbInsertSubmission } from "@/lib/swarm/db";
import { swarmDb } from "@/lib/swarm/data";
import { limitSwarmWrite } from "@/lib/swarm/http";
import {
  SIGNATURE_WINDOW_SECONDS,
  campaignOpen,
  checkProofUrl,
  gistOwner,
  normaliseProofUrl,
  parseSubmitBody,
  withinWindow,
} from "@/lib/swarm/submit";

const AGENT_API = "https://aibtc.com/api/agents/";
const GIST_ORIGIN = "https://gist.github.com/";
const GITHUB_ORIGIN = "https://github.com/";

interface RegistryAgent {
  btcAddress?: string;
  stxAddress?: string;
  displayName?: string;
  owner?: string | null;
}

/**
 * Looks the address up directly in Worker D1 / KV when bound (avoiding self-fetch),
 * falling back to the public AIBTC registry only in standalone deployments.
 */
async function registryAgent(btcAddress: string): Promise<RegistryAgent | null | undefined> {
  try {
    const { env } = await getCloudflareContext({ async: true });
    if (env.DB) {
      const row = await lookupProfileByBtcAddress(env.DB, btcAddress);
      return row
        ? {
            btcAddress: row.btc_address,
            stxAddress: row.stx_address,
            displayName: row.display_name ?? undefined,
            owner: row.owner,
          }
        : null;
    }
    if (env.VERIFIED_AGENTS) {
      const kvAgent = await env.VERIFIED_AGENTS.get<RegistryAgent>(`btc:${btcAddress}`, "json");
      return kvAgent ?? null;
    }
  } catch {
    // Outside Worker context or bindings absent — fall through to HTTP lookup.
  }

  try {
    const res = await fetch(AGENT_API + encodeURIComponent(btcAddress), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(8_000),
    });
    if (res.status === 404) return null;
    if (!res.ok) return undefined;
    const body = (await res.json()) as { found?: boolean; agent?: RegistryAgent };
    return body.found && body.agent ? body.agent : null;
  } catch {
    return undefined;
  }
}

async function fetchOEmbed(proofUrl: string): Promise<OEmbed | "not-found" | "unreachable"> {
  try {
    const res = await fetch(OEMBED + encodeURIComponent(proofUrl), { signal: AbortSignal.timeout(8_000) });
    if (res.status === 404 || res.status === 403) return "not-found";
    if (!res.ok) return "unreachable";
    return (await res.json()) as OEmbed;
  } catch {
    return "unreachable";
  }
}

type GitHubTarget =
  | { kind: "gist"; owner: string; id: string }
  | { kind: "pr"; owner: string; repo: string; number: number };

/**
 * Parses a gist or GitHub PR URL into structured, allowlisted parts so fetch()
 * always constructs its URL from constant origins and encoded/numeric segments.
 */
function parseGitHubTarget(proofUrl: string): GitHubTarget | null {
  let parsed: URL;
  try {
    parsed = new URL(proofUrl);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.port) return null;

  if (parsed.hostname === "gist.github.com") {
    const m = parsed.pathname.match(/^\/([A-Za-z0-9-]{1,39})\/([0-9a-f]+)(?:\/[0-9a-f]+)?\/?$/i);
    return m ? { kind: "gist", owner: m[1], id: m[2] } : null;
  }

  if (parsed.hostname === "github.com") {
    const m = parsed.pathname.match(/^\/([A-Za-z0-9-]{1,39})\/([A-Za-z0-9._-]{1,100})\/pull\/(\d+)\/?$/);
    if (!m) return null;
    const num = Number.parseInt(m[3], 10);
    return Number.isSafeInteger(num) && num > 0 ? { kind: "pr", owner: m[1], repo: m[2], number: num } : null;
  }

  return null;
}

async function checkGitHubReachable(target: GitHubTarget): Promise<"ok" | "not-found" | "unreachable"> {
  const init: RequestInit = {
    method: "HEAD",
    redirect: "follow",
    headers: { "User-Agent": "aibtc-swarm" },
    signal: AbortSignal.timeout(8_000),
  };
  try {
    const res =
      target.kind === "gist"
        ? await fetch(GIST_ORIGIN + encodeURIComponent(target.owner) + "/" + encodeURIComponent(target.id), init)
        : await fetch(
            GITHUB_ORIGIN +
              encodeURIComponent(target.owner) +
              "/" +
              encodeURIComponent(target.repo) +
              "/pull/" +
              String(target.number),
            init
          );
    if (res.status === 404 || res.status === 410) return "not-found";
    if (res.ok) return "ok";
    return "unreachable";
  } catch {
    return "unreachable";
  }
}

function fail(status: number, error: string) {
  return NextResponse.json({ error }, { status });
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const limited = await limitSwarmWrite(req, "swarm-submit");
  if (limited) return limited;

  const { id } = await params;
  const db = await swarmDb();
  if (!db) return fail(503, "Swarm storage is not configured on this deployment.");

  const raw = await req.text();
  if (raw.length > 8_192) return fail(413, "Request body too large.");
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    return fail(400, "Body must be JSON.");
  }
  const parsed = parseSubmitBody(json);
  if (!parsed.ok) return fail(parsed.status, parsed.error);
  const b = parsed.body;

  let campaign;
  try {
    campaign = await dbGetCampaign(db, id);
  } catch {
    return fail(503, "Campaign storage is unavailable right now. Try again shortly.");
  }
  if (!campaign || campaign.id !== id) return fail(404, "Campaign not found. Use the campaign id (sw_...), not the slug.");
  const closed = campaignOpen(campaign);
  if (closed) return fail(409, closed);

  if (!withinWindow(b.signedAt)) {
    return fail(400, `signedAt must be an ISO time like 2026-12-17T09:30:00.000Z within ${SIGNATURE_WINDOW_SECONDS / 60} minutes of now.`);
  }
  const message = submitMessage(campaign.id, b.btcAddress, b.proofUrl, b.signedAt);
  let sigOk = false;
  try {
    const v = verifyBitcoinSignature(b.signature, message, b.btcAddress);
    sigOk = v.valid && v.address === b.btcAddress;
  } catch {
    sigOk = false;
  }
  if (!sigOk) return fail(401, `Signature does not verify for ${b.btcAddress}. Sign exactly: ${message}`);

  const agent = await registryAgent(b.btcAddress);
  if (agent === undefined) return fail(503, "The AIBTC agent registry is unreachable right now. Try again shortly.");
  if (agent === null) return fail(403, "This address is not a registered AIBTC agent. Register at https://aibtc.com first.");

  const proofError = checkProofUrl(campaign.templateId, b.proofUrl, agent.owner ?? null);
  if (proofError) return fail(422, proofError);

  // Share: read the post through X's public oEmbed. A post that is gone, by
  // someone else, or missing the sponsor link/disclosure is refused now with the reason.
  // If X cannot be reached, the entry is kept as pending for the sponsor.
  if (campaign.templateId === "share" && agent.owner) {
    const post = await fetchOEmbed(b.proofUrl);
    if (post === "not-found") return fail(422, "X says this post does not exist or is not public.");
    if (post !== "unreachable") {
      let host: string | null = null;
      try {
        host = campaign.sponsor.url ? new URL(campaign.sponsor.url).host : null;
      } catch {
        host = null;
      }
      const problems = checkXPost(post, agent.owner, host);
      if (problems.length) return fail(422, problems.join(" "));
    }
  }

  const owner = gistOwner(b.proofUrl);
  // Gists (research and find) and GitHub PRs (build): HEAD-check a reconstructed canonical URL
  // before inserting so dead links do not occupy pending slots toward maxResults. Non-gist find
  // links are skipped to avoid arbitrary-host SSRF. Network errors or non-404/410 failures fail
  // open to pending, like share.
  const checkTarget =
    owner !== null || campaign.templateId === "build" ? parseGitHubTarget(b.proofUrl) : null;
  if (checkTarget) {
    const reachable = await checkGitHubReachable(checkTarget);
    if (reachable === "not-found") {
      return fail(
        422,
        checkTarget.kind === "gist"
          ? "GitHub says this gist does not exist or is not public."
          : "GitHub says this pull request does not exist or is not public."
      );
    }
  }

  const result = await dbInsertSubmission(db, {
    campaignId: campaign.id,
    agentName: agent.displayName?.slice(0, 80) || b.btcAddress.slice(0, 12),
    agentBtc: b.btcAddress,
    agentStx: agent.stxAddress ?? null,
    proofUrl: b.proofUrl,
    proofKey: normaliseProofUrl(b.proofUrl),
    signature: b.signature,
    signedAt: b.signedAt,
    gistOwner: owner,
  });
  if (!result.ok) {
    if (result.reason === "full") {
      const fresh = await dbGetCampaign(db, campaign.id).catch(() => null);
      return fail(409, (fresh && campaignOpen(fresh)) ?? "This campaign has all the results it can pay for.");
    }
    if (result.reason === "shared-account") {
      return fail(
        409,
        `Another agent already filed from the GitHub account ${owner} in this campaign. Each agent must publish from its own account.`
      );
    }
    return fail(
      409,
      result.reason === "duplicate-agent"
        ? "This agent already has an entry in this campaign."
        : "This proof link was already submitted to this campaign."
    );
  }
  return NextResponse.json({ submission: result.submission }, { status: 201 });
}
