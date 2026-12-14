/**
 * Read the events of a Stacks transaction from Hiro's v3 API, page by page,
 * until a caller's predicate is satisfied.
 *
 * `GET /extended/v3/transactions/{tx_id}/events` pages with a cursor (at most
 * 100 events a page). A payment verifier that read only the first page could
 * miss the transfer it looks for in a long transaction and blame the payer.
 *
 * Every loaded event is on-chain proof, so a caller may ACCEPT on a partial
 * load. It may only REFUSE on the payment itself once the load is `complete`.
 * `truncated` and `incomplete` are final (a retry repeats the same answer);
 * `unreachable` is worth retrying.
 */

import type { StacksApiFetchConfig } from "@/lib/stacks-api-fetch";
import { SYNC_PER_ATTEMPT_TIMEOUT_MS } from "@/lib/stacks-api-fetch";
import { hiroFailure, txUrl, type HiroClient, type HiroFailure, type StacksTx } from "./transactions";

/** Hiro's maximum `limit` on the events endpoint. */
export const TX_EVENT_PAGE_SIZE = 100;

/** Longest transaction read in full; a longer one is reported as truncated. */
export const TX_EVENT_MAX = 500;

/** Page requests allowed per transaction, whatever size Hiro returns the pages in. */
const TX_EVENT_MAX_PAGE_FETCHES = Math.ceil(TX_EVENT_MAX / TX_EVENT_PAGE_SIZE);

/**
 * `stacksApiFetch` budget for event pages. They run on a synchronous request
 * path, up to `TX_EVENT_MAX_PAGE_FETCHES` times in a row, so a slow or
 * rate-limited Hiro must fail fast instead of sleeping through the default
 * retries on every page. One attempt per page, no retry: a failed page comes
 * back as `unreachable` and the client retries the whole request.
 */
export const TX_EVENT_PAGE_FETCH_CONFIG: Pick<
  StacksApiFetchConfig,
  "retries" | "retries429" | "perAttemptTimeoutMs"
> = { retries: 1, retries429: 1, perAttemptTimeoutMs: SYNC_PER_ATTEMPT_TIMEOUT_MS };

/** A transaction event, reduced to what the verifiers read. */
export type TxEvent =
  /**
   * `amount` is the raw integer amount as decimal digits: other tokens in the
   * same tx can exceed what a JS number holds exactly, so callers convert only
   * the asset they check.
   */
  | { index: number; kind: "ft_transfer"; assetId: string; sender: string; recipient: string; amount: string }
  /** A native STX transfer; `amount` in micro-STX, as decimal digits. */
  | { index: number; kind: "stx_transfer"; sender: string; recipient: string; amount: string }
  /** A `print` from a contract; `hex` is the serialized Clarity value printed. */
  | { index: number; kind: "print"; contractId: string; hex: string }
  /** Anything else: NFT events, mints, burns, STX locks, non-print logs. */
  | { index: number; kind: "other" };

/** Events loaded so far, and Hiro's cursor for the next page (null: start from the first). */
export interface TxEventsProgress {
  events: TxEvent[];
  nextCursor: string | null;
}

export type TxEventsLoad = TxEventsProgress & {
  /** Pages loaded by this call; `> 0` means the events grew. */
  pages: number;
  /** Offsets (event counts) the loaded pages started at, so `boundTxEventsGap` can clear a healed gap. */
  loadedOffsets: number[];
} & (
    /** `found` accepted the events loaded so far. */
    | { state: "found" }
    /** Every event is loaded and `found` did not accept them. */
    | { state: "complete" }
    /** `TX_EVENT_MAX` events were loaded without a match and the transaction has more. Final. */
    | { state: "truncated" }
    /**
     * The rest cannot be read: the page-fetch cap was reached short of
     * `TX_EVENT_MAX` (pages smaller than asked), Hiro returned an event this
     * module cannot read, or a gap `boundTxEventsGap` gave up on. Final.
     */
    | { state: "incomplete"; detail: string }
    /**
     * A page could not be read now; retrying may succeed. `gapOffset` is set
     * when Hiro answered but had no page there (404, 400 "Transaction not
     * found", an empty page, or no cursor while events are missing): most
     * likely its index catching up, so `boundTxEventsGap` limits how long that
     * stays retryable.
     */
    | { state: "unreachable"; failure: Extract<HiroFailure, { kind: "rate_limited" | "unavailable" }>; gapOffset?: number }
  );

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

/**
 * Parse one v3 event. Returns a string describing the problem when an event
 * the verifiers depend on (an FT or STX transfer, or a print) is missing a
 * field: such an event is never skipped, since skipping it could refuse a real
 * payment or misread a swap.
 */
export function parseTxEvent(raw: unknown): TxEvent | string {
  if (!isObj(raw) || typeof raw.event_index !== "number") return "an event has no event_index";
  const index = raw.event_index;
  if (raw.type === "ft_asset") {
    const ft = raw.ft_asset;
    if (!isObj(ft)) return `event ${index} has no ft_asset`;
    if (typeof ft.type !== "string") return `FT event ${index} has no type`;
    if (ft.type !== "transfer") return { index, kind: "other" };
    const assetId = str(ft.asset_identifier);
    const sender = str(ft.sender);
    const recipient = str(ft.recipient);
    const amount = typeof ft.amount === "string" && /^\d+$/.test(ft.amount) ? ft.amount : undefined;
    if (!assetId || !sender || !recipient || !amount) {
      return `FT transfer event ${index} is missing asset_identifier, sender, recipient or amount`;
    }
    return { index, kind: "ft_transfer", assetId, sender, recipient, amount };
  }
  if (raw.type === "stx_asset") {
    const stx = raw.stx_asset;
    if (!isObj(stx)) return `event ${index} has no stx_asset`;
    if (typeof stx.type !== "string") return `STX event ${index} has no type`;
    if (stx.type !== "transfer") return { index, kind: "other" };
    const sender = str(stx.sender);
    const recipient = str(stx.recipient);
    const amount = typeof stx.amount === "string" && /^\d+$/.test(stx.amount) ? stx.amount : undefined;
    if (!sender || !recipient || !amount) {
      return `STX transfer event ${index} is missing sender, recipient or amount`;
    }
    return { index, kind: "stx_transfer", sender, recipient, amount };
  }
  if (raw.type === "contract_log") {
    const log = raw.contract_log;
    if (!isObj(log)) return `event ${index} has no contract_log`;
    if (typeof log.topic !== "string") return `log event ${index} has no topic`;
    if (log.topic !== "print") return { index, kind: "other" };
    const contractId = str(log.contract_id);
    const hex = isObj(log.value) ? str(log.value.hex) : undefined;
    if (!contractId || !hex) return `print event ${index} is missing contract_id or value.hex`;
    return { index, kind: "print", contractId, hex };
  }
  return { index, kind: "other" };
}

/**
 * Append the events of `tx` not yet in `from`, one page at a time, and stop as
 * soon as `found(events)` is true. `found` must accept a subset of what the
 * caller's real checks accept, so that stopping early can never accept a
 * payment those checks would refuse.
 */
export async function loadTxEvents(
  /**
   * `first` sends this call's first page request, `rest` the ones after it.
   * Production gives `rest` `TX_EVENT_PAGE_FETCH_CONFIG` (fail fast) and
   * `first` the default retries, since every check that reads events needs
   * at least one page.
   */
  clients: { first: HiroClient; rest: HiroClient },
  tx: Pick<StacksTx, "txid" | "eventCount">,
  found: (events: TxEvent[]) => boolean,
  from: TxEventsProgress = { events: [], nextCursor: null }
): Promise<TxEventsLoad> {
  const events = [...from.events];
  let nextCursor = from.nextCursor;
  const loadedOffsets: number[] = [];
  let fetches = 0;
  const progress = () => ({ events, nextCursor, pages: loadedOffsets.length, loadedOffsets });
  const gap = (detail: string): TxEventsLoad => ({
    state: "unreachable",
    ...progress(),
    failure: { kind: "unavailable", detail },
    gapOffset: events.length,
  });

  for (;;) {
    if (found(events)) return { state: "found", ...progress() };
    if (events.length >= tx.eventCount) return { state: "complete", ...progress() };
    if (events.length >= TX_EVENT_MAX) return { state: "truncated", ...progress() };
    if (fetches >= TX_EVENT_MAX_PAGE_FETCHES) {
      return {
        state: "incomplete",
        ...progress(),
        detail: `Hiro returned ${events.length} of the transaction's ${tx.eventCount} events in ${fetches} pages`,
      };
    }
    // Only the first page goes without a cursor; a later page without one
    // would read the first page again.
    if (events.length > 0 && !nextCursor) return gap(`Hiro gave no cursor after event ${events.length}`);

    const client = fetches === 0 ? clients.first : clients.rest;
    fetches++;
    const url =
      `${txUrl(client.apiBase, tx.txid)}/events?limit=${TX_EVENT_PAGE_SIZE}` +
      (nextCursor ? `&cursor=${encodeURIComponent(nextCursor)}` : "");
    let body: unknown;
    try {
      const res = await client.fetch(url);
      if (!res.ok) {
        // The tx itself was found, so "no events here" means Hiro's events
        // index is behind: a 404, or the 400 "Transaction not found" it gives
        // for a tx it has not indexed (seen for pending txs on 2026-12-14).
        // A 422 is treated the same, so whatever it means it ends in a
        // verdict once boundTxEventsGap gives up, instead of retrying forever.
        if (res.status === 404 || res.status === 400 || res.status === 422) {
          await res.body?.cancel().catch(() => {});
          return gap(`Hiro has no events page at event ${events.length} yet (HTTP ${res.status})`);
        }
        const failure = await hiroFailure(res);
        return {
          state: "unreachable",
          ...progress(),
          failure:
            failure.kind === "rate_limited"
              ? failure
              : { kind: "unavailable", detail: `Hiro returned HTTP ${res.status} for an events page` },
        };
      }
      body = await res.json();
    } catch (err) {
      return { state: "unreachable", ...progress(), failure: { kind: "unavailable", detail: String(err) } };
    }

    const results = isObj(body) && Array.isArray(body.results) ? body.results : undefined;
    if (!results) {
      return {
        state: "unreachable",
        ...progress(),
        failure: { kind: "unavailable", detail: "Hiro's events response has no results" },
      };
    }
    if (results.length === 0) return gap(`Hiro returned an empty events page at event ${events.length}`);
    const page: TxEvent[] = [];
    for (const raw of results) {
      const ev = parseTxEvent(raw);
      if (typeof ev === "string") return { state: "incomplete", ...progress(), detail: `Hiro returned an unreadable event: ${ev}` };
      page.push(ev);
    }
    loadedOffsets.push(events.length);
    events.push(...page);
    const cursor = isObj(body) && isObj(body.cursor) ? body.cursor.next : undefined;
    nextCursor = typeof cursor === "string" && cursor !== "" ? cursor : null;
  }
}

/** A gap still there this long after it was first hit is a hole, not lag. */
export const TX_EVENT_GAP_MAX_AGE_MS = 15 * 60 * 1000;

/** How long a gap record is kept; well past `TX_EVENT_GAP_MAX_AGE_MS`. */
const TX_EVENT_GAP_TTL_SECONDS = 24 * 60 * 60;

/** KV key of the gap record for `txid` at event `offset`. */
export function txEventsGapKey(txid: string, offset: number): string {
  return `tx-events-gap:${txid.toLowerCase().replace(/^0x/, "")}:${offset}`;
}

/**
 * Bound how long an event gap stays retryable, so a hole in Hiro's index that
 * never heals still ends in a verdict. The first time a load hits a gap
 * (`gapOffset`), the time is written to KV under txid + offset, once. From
 * `TX_EVENT_GAP_MAX_AGE_MS` after that first hit, the load comes back as
 * `incomplete`, which callers report as final with their "do not pay again"
 * message. The bound depends on time only, not on how often clients retry, and
 * the record is never rewritten, so concurrent requests cannot move it.
 *
 * A gap before the first page (offset 0) is not bounded: see below.
 *
 * A page read at an offset clears any record there, so a gap that healed does
 * not make a later lag at that offset final at once. Without KV, or when KV
 * fails, the load is returned as is: a gap is never made final on a guess.
 *
 * Approach from aibtcdev/landing-page#1147.
 */
export async function boundTxEventsGap(
  load: TxEventsLoad,
  txid: string,
  kv: Pick<KVNamespace, "get" | "put" | "delete"> | undefined,
  now: number = Date.now()
): Promise<TxEventsLoad> {
  if (!kv) return load;
  try {
    for (const offset of load.loadedOffsets) {
      const key = txEventsGapKey(txid, offset);
      // A get costs less than a delete, and most loads have no record to clear.
      if ((await kv.get(key)) != null) await kv.delete(key);
    }
  } catch {
    // A record left behind only shortens a later gap's window: carry on.
  }
  // A gap at offset 0 means Hiro has served no events page for a tx it did
  // find: its events index is behind the tx itself. That says nothing about
  // the events, so it is never made final (a direct payout would otherwise be
  // held as unreadable for good). Only a gap after served pages is bounded.
  if (load.state !== "unreachable" || !load.gapOffset) return load;
  const key = txEventsGapKey(txid, load.gapOffset);
  try {
    const prev = await kv.get(key);
    const firstAt = prev ? (JSON.parse(prev) as { firstAt?: unknown }).firstAt : undefined;
    if (typeof firstAt !== "number") {
      await kv.put(key, JSON.stringify({ firstAt: now }), {
        expirationTtl: TX_EVENT_GAP_TTL_SECONDS,
      });
      return load;
    }
    if (now - firstAt >= TX_EVENT_GAP_MAX_AGE_MS) {
      const { events, nextCursor, pages, loadedOffsets } = load;
      return {
        state: "incomplete",
        events,
        nextCursor,
        pages,
        loadedOffsets,
        detail: `Hiro has had no events page at event ${load.gapOffset} for ${TX_EVENT_GAP_MAX_AGE_MS / 60_000} minutes`,
      };
    }
  } catch {
    // Fail open: the load stays retryable.
  }
  return load;
}
