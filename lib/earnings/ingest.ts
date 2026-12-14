/**
 * Hiro ingestion for the earnings indexer (issue #978), on Hiro's v3 API.
 *
 * Each tracked asset has its own transfer list on Hiro (STX received; sBTC and
 * aeUSDC sent and received), newest first and paged by cursor. Every entry is
 * one transfer event, keyed by its transaction and its event index in that
 * transaction, so one list call per page yields the inbound transfers with no
 * per-tx fetch.
 *
 * Each list ("feed") is walked on its own, with its own high-water mark, so a
 * failed read of one feed never moves another's mark past transfers it has not
 * read. See `walkFeed`.
 */

import { fetchTransfers, fetchPrincipalTxs, PRINCIPAL_PAGE_MAX, type PrincipalTransfer, type TransferFeed } from "../hiro/principals";
import { fetchStacksTx, keyedHiroClient, type HiroClient, type HiroFailure } from "../hiro/transactions";
import { loadTxEvents } from "../hiro/tx-events";
import { AEUSDC_ASSET_ID, SBTC_ASSET_ID, STX_ASSET_INFO, assetInfoForAsset, assetInfoForFt, type AssetInfo } from "./assets";
import { EARNINGS_HIRO_PAGE_LIMIT, EARNINGS_MAX_PAGES_PER_AGENT, FIRST_FUNDER_MAX_PAGES } from "./constants";
import type { InboundTransfer } from "./types";
import type { Logger } from "../logging";

export type FeedKey = "stx" | "sbtc" | "aeusdc";

export interface FeedSpec {
  key: FeedKey;
  feed: TransferFeed;
  info: AssetInfo;
}

/** The transfer lists the indexer reads for every agent. */
export const EARNINGS_FEEDS: readonly FeedSpec[] = [
  { key: "stx", feed: { kind: "stx_inbound" }, info: STX_ASSET_INFO },
  { key: "sbtc", feed: { kind: "ft", assetId: SBTC_ASSET_ID }, info: assetInfoForAsset("sbtc") },
  { key: "aeusdc", feed: { kind: "ft", assetId: AEUSDC_ASSET_ID }, info: assetInfoForAsset("aeusdc") },
];

/**
 * Walk progress of one feed.
 *
 * Everything at or below block `hwm` has been read. While a walk is under way
 * (`cursor` set) it resumes from `cursor`, and `top` is the newest block it
 * has seen; when it reaches `hwm`, `hwm` moves up to `top`. Transfers that land
 * above `top` meanwhile are picked up by the next walk, which starts from the
 * newest entry again.
 */
export interface FeedState {
  hwm: number;
  cursor: string | null;
  top: number;
}

export function earningsHiroClient(env: { HIRO_API_KEY?: string }, logger?: Logger): HiroClient {
  return keyedHiroClient(env.HIRO_API_KEY, { logger });
}

function parseAmount(raw: string): number | null {
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n < 0) return null;
  return n;
}

/** The transfer as an inbound transfer to `agentStx`, or null when it is not one (outbound, mint, self, zero). */
export function inboundTransfer(t: PrincipalTransfer, agentStx: string, info: AssetInfo): InboundTransfer | null {
  if (t.recipient !== agentStx || !t.sender || t.sender === agentStx) return null;
  const amountRaw = parseAmount(t.amount);
  if (!amountRaw) return null;
  return {
    txId: t.txid,
    eventIndex: t.eventIndex,
    senderStx: t.sender,
    recipientAgentStx: agentStx,
    asset: info.asset,
    amountRaw,
    stxBlockHeight: t.blockHeight,
    blockTime: t.blockTime,
  };
}

export interface FeedWalk {
  transfers: InboundTransfer[];
  state: FeedState;
  hiroCalls: number;
  /** Set when a page could not be read; the state keeps the walk's progress. */
  failure?: HiroFailure;
}

/**
 * Read one feed from where `state` left off, at most
 * `EARNINGS_MAX_PAGES_PER_AGENT` pages, stopping at the high-water mark or at
 * the earnings floor (`floorSec`, the agent's registration; 0 = none).
 */
export async function walkFeed(
  client: HiroClient,
  agentStx: string,
  spec: FeedSpec,
  state: FeedState,
  floorSec: number
): Promise<FeedWalk> {
  const transfers: InboundTransfer[] = [];
  let cursor = state.cursor;
  let top = state.top;
  let hiroCalls = 0;
  for (let p = 0; p < EARNINGS_MAX_PAGES_PER_AGENT; p++) {
    const page = await fetchTransfers(client, agentStx, spec.feed, { limit: EARNINGS_HIRO_PAGE_LIMIT, cursor });
    hiroCalls++;
    if (!page.ok) {
      // A saved cursor Hiro refuses (400) would fail the same way every tick:
      // drop it and walk again from the newest entry. `top` and `hwm` stay,
      // so nothing between them is skipped; pages read again are ignored on
      // insert.
      const restart = page.failure.kind === "rejected" && cursor !== null;
      return { transfers, state: { hwm: state.hwm, cursor: restart ? null : cursor, top }, hiroCalls, failure: page.failure };
    }
    let reachedRead = false;
    for (const t of page.value.items) {
      // Newest first: once an entry is at or below the mark, or before the
      // agent joined, so is everything after it.
      if (t.blockHeight <= state.hwm || t.blockTime < floorSec) {
        reachedRead = true;
        break;
      }
      top = Math.max(top, t.blockHeight);
      const inbound = inboundTransfer(t, agentStx, spec.info);
      if (inbound) transfers.push(inbound);
    }
    if (reachedRead || !page.value.nextCursor) {
      return { transfers, state: { hwm: Math.max(state.hwm, top), cursor: null, top: 0 }, hiroCalls };
    }
    cursor = page.value.nextCursor;
  }
  return { transfers, state: { hwm: state.hwm, cursor, top }, hiroCalls };
}

export interface FirstFunderResult {
  firstFunder: string | null;
  block: number | null;
  status: "ok" | "none" | "failed";
}

/**
 * The sender of the first inbound transfer (STX, sBTC or aeUSDC) in the
 * address's oldest transaction. An address's first on-chain tx is almost
 * always its funding (you must receive before you can pay fees), so this is a
 * reliable signal.
 *
 * v3 lists newest first only, so this walks the address's history to its end.
 * An address with more than `FIRST_FUNDER_MAX_PAGES` pages of history is
 * `none` (no confident funder, cached for good like any `none`), not `failed`,
 * which would walk it again every hour.
 */
export async function fetchFirstFunder(client: HiroClient, address: string, logger?: Logger): Promise<FirstFunderResult> {
  const failed: FirstFunderResult = { firstFunder: null, block: null, status: "failed" };
  let cursor: string | null = null;
  let oldest: string | null = null;
  for (let p = 0; ; p++) {
    if (p >= FIRST_FUNDER_MAX_PAGES) {
      logger?.info("earnings.first_funder_history_too_long", { address, pages: p });
      return { firstFunder: null, block: null, status: "none" };
    }
    const page = await fetchPrincipalTxs(client, address, { limit: PRINCIPAL_PAGE_MAX, cursor });
    if (!page.ok) {
      logger?.warn("earnings.first_funder_lookup_failed", { address, failure: page.failure });
      return failed;
    }
    const last = page.value.items[page.value.items.length - 1];
    if (last) oldest = last.txid;
    if (!page.value.nextCursor) break;
    cursor = page.value.nextCursor;
  }
  if (!oldest) return { firstFunder: null, block: null, status: "none" };

  const tx = await fetchStacksTx(client, oldest);
  if (!tx.ok) {
    logger?.warn("earnings.first_funder_lookup_failed", { address, txid: oldest, failure: tx.failure });
    return failed;
  }
  if (tx.value.status !== "success") return { firstFunder: null, block: null, status: "none" };
  // Stop at the first transfer into the address in a tracked asset. The
  // events read in order, so whatever came before it holds none.
  const isFunding = (ev: { kind: string; recipient?: string; assetId?: string }) =>
    ev.recipient === address && (ev.kind === "stx_transfer" || (ev.kind === "ft_transfer" && !!assetInfoForFt(ev.assetId ?? "")));
  const load = await loadTxEvents({ first: client, rest: client }, tx.value, (events) => events.some(isFunding));
  if (load.state === "unreachable" || load.state === "incomplete") {
    logger?.warn("earnings.first_funder_lookup_failed", { address, txid: oldest, state: load.state });
    return failed;
  }
  const funding = load.events.find(isFunding);
  if (!funding || (funding.kind !== "stx_transfer" && funding.kind !== "ft_transfer")) {
    return { firstFunder: null, block: null, status: "none" };
  }
  return { firstFunder: funding.sender, block: tx.value.blockHeight, status: "ok" };
}
