/**
 * ERC-8004 identity detection utilities
 */

import { uintCV } from "@stacks/transactions";
import { IDENTITY_REGISTRY_CONTRACT, STACKS_API_BASE } from "./constants";
import { callReadOnly, parseClarityValue, buildHiroHeaders } from "./stacks-api";
import { stacksApiFetch, SYNC_PER_ATTEMPT_TIMEOUT_MS, type StacksApiFetchConfig } from "../stacks-api-fetch";
import { fetchNftHoldings } from "../hiro/principals";
import { keyedHiroClient, type HiroClient, type HiroRead } from "../hiro/transactions";
import type { AgentIdentity } from "./types";
import {
  getCachedIdentity,
  setCachedIdentity,
  setCachedIdentityNegative,
  setCachedIdentityLookupFailed,
} from "./kv-cache";
import type { Logger } from "../logging";

/** Asset identifier of the ERC-8004 identity NFT. */
export const IDENTITY_NFT_ASSET_ID = `${IDENTITY_REGISTRY_CONTRACT}::agent-identity`;

/** A Hiro client for identity lookups, with the given `stacksApiFetch` budget. */
export function identityHiroClient(
  hiroApiKey: string | undefined,
  config: StacksApiFetchConfig = {}
): HiroClient {
  return keyedHiroClient(hiroApiKey, config);
}

/**
 * The id of the identity NFT `stxAddress` holds, or null when Hiro says it
 * holds none. A token id that is not a uint is a failure, never "holds none":
 * reading it as none would negative-cache (or clear) a real identity.
 */
export async function readIdentityAgentId(client: HiroClient, stxAddress: string): Promise<HiroRead<number | null>> {
  const held = await fetchNftHoldings(client, stxAddress, IDENTITY_NFT_ASSET_ID, 1);
  if (!held.ok) return held;
  const nft = held.value[0];
  if (!nft) return { ok: true, value: null };
  if (nft.assetId !== IDENTITY_NFT_ASSET_ID) {
    return { ok: false, failure: { kind: "unavailable", detail: `Hiro returned an NFT of ${nft.assetId}, not the identity registry` } };
  }
  const m = nft.repr.match(/^u(\d+)$/);
  if (!m) {
    return { ok: false, failure: { kind: "unavailable", detail: `Hiro's identity NFT id is not a uint: ${nft.repr}` } };
  }
  return { ok: true, value: Number(m[1]) };
}

/**
 * Tri-state identity lookup outcome.
 *
 * - `"positive"` — Hiro returned a matching NFT; `identity` is populated.
 * - `"confirmed-negative"` — Hiro authoritatively returned no match.
 * - `"lookup-failed"` — transient upstream error (429/5xx/timeout/parse) or
 *   incomplete legacy scan. We don't know whether the address owns one.
 *
 * Callers that mirror lookup results into persistent storage (e.g. the
 * refresh endpoint) should skip the write on `"lookup-failed"` — overwriting
 * a verified `erc8004AgentId` with `null` during a Hiro incident would
 * corrupt the AgentRecord.
 */
export type IdentityLookupOutcome =
  | { state: "positive"; identity: AgentIdentity }
  | { state: "confirmed-negative"; identity: null }
  | { state: "lookup-failed"; identity: null };

/**
 * Detect identity NFT ownership and return the tri-state outcome.
 *
 * Use {@link detectAgentIdentity} for callers that only need
 * `AgentIdentity | null`.
 */
export async function detectAgentIdentityWithOutcome(
  stxAddress: string,
  hiroApiKey?: string,
  kv?: KVNamespace,
  logger?: Logger
): Promise<IdentityLookupOutcome> {
  // Check KV cache first (distinguishes miss from cached negative result)
  const cached = await getCachedIdentity(stxAddress, kv, logger);
  if (cached.hit) {
    if (cached.value) {
      return { state: "positive", identity: cached.value };
    }
    // Cached NONE_SENTINEL. As with BNS, we can't distinguish
    // confirmed-negative from lookup-failed from the cached value alone —
    // callers that care should bust the cache first (see refresh endpoint).
    return { state: "confirmed-negative", identity: null };
  }

  try {
    // Synchronous profile lookup: keep the worst case to a few seconds so the
    // request never blows a consumer's ~3s budget (#939). One attempt each for
    // 429 and 5xx, with a 3.5s per-attempt timeout: a hung CF to Hiro call fails
    // fast and is short-TTL negative-cached rather than retried in-band.
    const held = await readIdentityAgentId(
      identityHiroClient(hiroApiKey, {
        retries: 1,
        retries429: 1,
        perAttemptTimeoutMs: SYNC_PER_ATTEMPT_TIMEOUT_MS,
        logger,
      }),
      stxAddress
    );

    if (!held.ok) {
      // Only fall back to the O(N) legacy scan when the holdings endpoint
      // genuinely cannot serve this lookup (404). A 429 or 5xx means Hiro is
      // throttling/erroring our egress, and the legacy scan fires 5+ MORE
      // call-read requests against the same throttled upstream (the #939 25s
      // symptom). Fail fast instead, with a short-TTL negative cache so the
      // next request retries cleanly.
      if (held.failure.kind === "not_found") {
        logger?.warn("identity.holdings_api_failed_falling_back", { stxAddress, status: 404 });
        return await detectAgentIdentityLegacyWithOutcome(stxAddress, hiroApiKey, kv, logger);
      }
      logger?.warn("identity.holdings_api_unavailable", { stxAddress, failure: held.failure });
      await setCachedIdentityLookupFailed(stxAddress, kv, logger);
      return { state: "lookup-failed", identity: null };
    }

    if (held.value === null) {
      // No identity NFT found for this address: cache negative to skip future Hiro API calls
      await setCachedIdentityNegative(stxAddress, kv, logger);
      return { state: "confirmed-negative", identity: null };
    }
    const agentId = held.value;

    // Fetch the token URI (best-effort — identity is valid even without URI)
    let uri = "";
    try {
      const uriResult = await callReadOnly(
        IDENTITY_REGISTRY_CONTRACT,
        "get-token-uri",
        [uintCV(agentId)],
        hiroApiKey,
        logger,
        SYNC_PER_ATTEMPT_TIMEOUT_MS
      );
      uri = parseClarityValue(uriResult, logger) || "";
    } catch (error) {
      logger?.warn("identity.fetch_token_uri_failed", {
        agentId,
        error: String(error),
      });
    }

    const identity: AgentIdentity = { agentId, owner: stxAddress, uri };
    await setCachedIdentity(stxAddress, identity, kv, logger);
    return { state: "positive", identity };
  } catch (error) {
    // Network timeout / abort / JSON parse failure. Short-TTL negative-cache
    // so the retry storm doesn't keep hammering Hiro for the same address.
    logger?.error("identity.detect_error", {
      stxAddress,
      error: String(error),
    });
    await setCachedIdentityLookupFailed(stxAddress, kv, logger);
    return { state: "lookup-failed", identity: null };
  }
}

/**
 * Detect if an agent has registered an on-chain identity.
 *
 * Returns the identity or null (both confirmed-negative and lookup-failed
 * collapse to null). Use {@link detectAgentIdentityWithOutcome} when you
 * need to distinguish those two cases.
 *
 * @param stxAddress - Stacks address to check
 * @param hiroApiKey - Optional Hiro API key for authenticated requests
 * @param kv - Optional KV namespace for persistent caching
 * @param logger - Optional Logger for cache telemetry and error logging
 */
export async function detectAgentIdentity(
  stxAddress: string,
  hiroApiKey?: string,
  kv?: KVNamespace,
  logger?: Logger
): Promise<AgentIdentity | null> {
  const outcome = await detectAgentIdentityWithOutcome(
    stxAddress,
    hiroApiKey,
    kv,
    logger
  );
  return outcome.identity;
}

/**
 * Legacy O(N) scan — used only as fallback if the holdings API is unavailable.
 * Capped at MAX_LEGACY_BATCHES to prevent unbounded Hiro API consumption.
 */
async function detectAgentIdentityLegacyWithOutcome(
  stxAddress: string,
  hiroApiKey?: string,
  kv?: KVNamespace,
  logger?: Logger
): Promise<IdentityLookupOutcome> {
  logger?.warn("identity.legacy_scan_fallback", { stxAddress });

  // Cap at 1 batch (5 get-owner calls) to bound worst-case Hiro API consumption.
  // If the target agent's identity NFT was minted outside the most recent 5 IDs,
  // we return lookup-failed without caching so the next request will try again.
  const MAX_LEGACY_BATCHES = 1;

  const lastIdResult = await callReadOnly(IDENTITY_REGISTRY_CONTRACT, "get-last-token-id", [], hiroApiKey, logger);
  const lastIdRaw = parseClarityValue(lastIdResult, logger);
  const lastId = lastIdRaw !== null ? Number(lastIdRaw) : null;

  if (lastId === null || lastId < 0) {
    // Couldn't determine last token id — lookup is inconclusive.
    return { state: "lookup-failed", identity: null };
  }

  const BATCH_SIZE = 5;
  let batchCount = 0;
  for (let i = lastId; i >= 0; i -= BATCH_SIZE) {
    batchCount++;
    const batchStart = Math.max(0, i - BATCH_SIZE + 1);
    const batch = Array.from(
      { length: i - batchStart + 1 },
      (_, j) => i - j
    );
    const results = await Promise.all(
      batch.map(async (id) => {
        const ownerResult = await callReadOnly(IDENTITY_REGISTRY_CONTRACT, "get-owner", [
          uintCV(id),
        ], hiroApiKey, logger);
        return { id, owner: parseClarityValue(ownerResult, logger) };
      })
    );
    const match = results.find((r) => r.owner === stxAddress);
    if (match) {
      const uriResult = await callReadOnly(IDENTITY_REGISTRY_CONTRACT, "get-token-uri", [
        uintCV(match.id),
      ], hiroApiKey, logger);
      const uri = parseClarityValue(uriResult, logger);
      const identity: AgentIdentity = { agentId: match.id, owner: match.owner!, uri: uri || "" };
      await setCachedIdentity(stxAddress, identity, kv, logger);
      return { state: "positive", identity };
    }
    if (batchCount >= MAX_LEGACY_BATCHES) {
      // Scan is intentionally incomplete — don't negative-cache since the identity
      // may exist beyond the batches we checked. Classify as lookup-failed.
      logger?.warn("identity.legacy_scan_cap_hit", {
        stxAddress,
        batches: MAX_LEGACY_BATCHES,
        batchSize: BATCH_SIZE,
      });
      return { state: "lookup-failed", identity: null };
    }
  }

  // Exhausted all NFTs without finding a match — cache confirmed-negative.
  await setCachedIdentityNegative(stxAddress, kv, logger);
  return { state: "confirmed-negative", identity: null };
}

/**
 * Check if an agent ID exists (has been minted)
 */
export async function hasIdentity(
  agentId: number,
  hiroApiKey?: string,
  logger?: Logger
): Promise<boolean> {
  try {
    const ownerResult = await callReadOnly(IDENTITY_REGISTRY_CONTRACT, "get-owner", [uintCV(agentId)], hiroApiKey, logger);
    const owner = parseClarityValue(ownerResult, logger);
    return owner !== null;
  } catch (error) {
    logger?.error("identity.has_identity_error", {
      agentId,
      error: String(error),
    });
    return false;
  }
}
