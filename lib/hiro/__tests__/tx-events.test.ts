import { describe, expect, it } from "vitest";
import {
  TX_EVENT_GAP_MAX_AGE_MS,
  TX_EVENT_MAX,
  boundTxEventsGap,
  loadTxEvents,
  parseTxEvent,
  txEventsGapKey,
  type TxEventsLoad,
} from "../tx-events";
import type { HiroClient } from "../transactions";
import { createMockKV } from "@/lib/inbox/__tests__/kv-mock";
import { fakeHiro, json, v3FtTransfer, v3Print, v3Tx, type V3Event } from "./fake-hiro";

const API = "https://api.hiro.so";
const TXID = "0xabcd";
/** Filler events (STX locks) the verifiers do not read. */
const stxEvents = (n: number, from = 0): V3Event[] =>
  Array.from({ length: n }, (_, i) => ({ event_index: from + i, type: "stx_asset", stx_asset: { type: "lock" } }));

function setup(events: V3Event[], opts: { pageSize?: number; eventsPage?: (offset: number) => Response | undefined } = {}) {
  const fetchFn = fakeHiro({ tx: v3Tx({ tx_id: TXID }), events, ...opts });
  const client: HiroClient = { apiBase: API, fetch: (url) => fetchFn(url) };
  const tx = { txid: TXID, eventCount: events.length };
  return {
    fetchFn,
    load: (found: (e: unknown[]) => boolean = () => false) => loadTxEvents({ first: client, rest: client }, tx, found),
  };
}

describe("parseTxEvent", () => {
  it("reads an FT transfer and a print", () => {
    expect(parseTxEvent(v3FtTransfer(0, "SPA", "SPB", 5))).toEqual({
      index: 0, kind: "ft_transfer", assetId: expect.stringContaining("::sbtc-token"), sender: "SPA", recipient: "SPB", amount: "5",
    });
  });

  it("keeps an amount too large for a JS number exactly, as digits", () => {
    const big = {
      event_index: 0,
      type: "ft_asset",
      ft_asset: { type: "transfer", asset_identifier: "SP1.token::t", sender: "SPA", recipient: "SPB", amount: "5000000000000000000000" },
    };
    expect(parseTxEvent(big)).toMatchObject({ kind: "ft_transfer", amount: "5000000000000000000000" });
    expect(parseTxEvent(v3Print(1, "SP1.c", "0x0200"))).toEqual({ index: 1, kind: "print", contractId: "SP1.c", hex: "0x0200" });
  });

  it("reads mints, burns, non-print logs and other types as other", () => {
    expect(parseTxEvent({ event_index: 0, type: "ft_asset", ft_asset: { type: "mint" } })).toEqual({ index: 0, kind: "other" });
    expect(parseTxEvent({ event_index: 1, type: "contract_log", contract_log: { topic: "other" } })).toEqual({ index: 1, kind: "other" });
    expect(parseTxEvent({ event_index: 2, type: "nft_asset" })).toEqual({ index: 2, kind: "other" });
    expect(parseTxEvent({ event_index: 3, type: "stx_asset", stx_asset: { type: "lock", locked_amount: "5" } })).toEqual({ index: 3, kind: "other" });
  });

  it.each([
    ["an FT transfer with no amount", { event_index: 0, type: "ft_asset", ft_asset: { type: "transfer", asset_identifier: "a::b", sender: "x", recipient: "y" } }],
    ["an FT transfer with a non-integer amount", { ...v3FtTransfer(0, "x", "y", 1), ft_asset: { type: "transfer", asset_identifier: "a::b", sender: "x", recipient: "y", amount: "1.5" } }],
    ["a print with no value", { event_index: 0, type: "contract_log", contract_log: { contract_id: "SP1.c", topic: "print" } }],
    ["an event with no index", { type: "stx_asset" }],
    ["a log event with no topic", { event_index: 0, type: "contract_log", contract_log: { contract_id: "SP1.c", value: { hex: "0x00" } } }],
    ["an FT event with no type", { event_index: 0, type: "ft_asset", ft_asset: { asset_identifier: "a::b", sender: "x", recipient: "y", amount: "1" } }],
    ["an STX transfer with no recipient", { event_index: 0, type: "stx_asset", stx_asset: { type: "transfer", sender: "x", amount: "1" } }],
    ["an STX event with no type", { event_index: 0, type: "stx_asset", stx_asset: { sender: "x", recipient: "y", amount: "1" } }],
  ])("refuses %s rather than skip it", (_name, raw) => {
    expect(typeof parseTxEvent(raw)).toBe("string");
  });
});

describe("parseTxEvent STX", () => {
  it("reads an STX transfer", () => {
    expect(parseTxEvent({ event_index: 4, type: "stx_asset", stx_asset: { type: "transfer", sender: "SPA", recipient: "SPB", amount: "50000000", memo: { hex: "0x", repr: "" } } }))
      .toEqual({ index: 4, kind: "stx_transfer", sender: "SPA", recipient: "SPB", amount: "50000000" });
  });
});

describe("loadTxEvents", () => {
  it("pages with Hiro's cursor until every event is read", async () => {
    const { fetchFn, load } = setup(stxEvents(250));
    const r = await load();
    expect(r).toMatchObject({ state: "complete", pages: 3, loadedOffsets: [0, 100, 200] });
    expect(r.events).toHaveLength(250);
    expect(fetchFn.mock.calls.map(([u]) => new URL(String(u)).search)).toEqual([
      "?limit=100",
      "?limit=100&cursor=100",
      "?limit=100&cursor=200",
    ]);
  });

  it("stops as soon as found accepts", async () => {
    const { fetchFn, load } = setup(stxEvents(250));
    const r = await load((evs) => evs.length >= 100);
    expect(r.state).toBe("found");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("asks for nothing when the tx has no events", async () => {
    const { fetchFn, load } = setup([]);
    expect((await load()).state).toBe("complete");
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("sends this call's first page through `first` and the rest through `rest`", async () => {
    const fetchFn = fakeHiro({ tx: v3Tx(), events: stxEvents(250) });
    const seen: string[] = [];
    const via = (name: string): HiroClient => ({ apiBase: API, fetch: (u) => (seen.push(name), fetchFn(u)) });
    await loadTxEvents({ first: via("first"), rest: via("rest") }, { txid: TXID, eventCount: 250 }, () => false);
    expect(seen).toEqual(["first", "rest", "rest"]);
  });

  it("resumes from saved progress", async () => {
    const fetchFn = fakeHiro({ tx: v3Tx(), events: stxEvents(150) });
    const c: HiroClient = { apiBase: API, fetch: (u) => fetchFn(u) };
    const first = await loadTxEvents({ first: c, rest: c }, { txid: TXID, eventCount: 150 }, (e) => e.length >= 100);
    const rest = await loadTxEvents({ first: c, rest: c }, { txid: TXID, eventCount: 150 }, () => false, first);
    expect(rest).toMatchObject({ state: "complete", loadedOffsets: [100] });
    expect(rest.events).toHaveLength(150);
  });

  it(`reports truncated past ${TX_EVENT_MAX} events`, async () => {
    expect((await setup(stxEvents(TX_EVENT_MAX + 1)).load()).state).toBe("truncated");
  });

  it("reports incomplete when Hiro serves pages smaller than asked, past the fetch cap", async () => {
    const r = await setup(stxEvents(300), { pageSize: 50 }).load();
    expect(r).toMatchObject({ state: "incomplete", detail: expect.stringContaining("250 of the transaction's 300") });
  });

  it("reports an unreadable event as incomplete, naming it", async () => {
    const bad = { event_index: 1, type: "ft_asset", ft_asset: { type: "transfer" } };
    const r = await setup([...stxEvents(1), bad]).load();
    expect(r).toMatchObject({ state: "incomplete", detail: expect.stringContaining("FT transfer event 1") });
  });

  it.each([
    ["404", () => json({}, 404)],
    ["400 Transaction not found (index behind)", () => json({ message: "Transaction not found" }, 400)],
    ["422", () => json({}, 422)],
    ["an empty page", () => json({ results: [], cursor: { next: null } })],
  ])("marks %s as a gap at its offset", async (_name, page) => {
    const r = await setup(stxEvents(150), { eventsPage: (o) => (o === 100 ? page() : undefined) }).load();
    expect(r).toMatchObject({ state: "unreachable", gapOffset: 100, loadedOffsets: [0] });
  });

  it("marks a missing cursor while events are still missing as a gap", async () => {
    const r = await setup(stxEvents(150), {
      eventsPage: (o) => (o === 0 ? json({ results: stxEvents(100), cursor: { next: null } }) : undefined),
    }).load();
    expect(r).toMatchObject({ state: "unreachable", gapOffset: 100 });
  });

  it.each([401, 403, 408, 410, 503])("keeps a page %i retryable and not a gap", async (status) => {
    const r = await setup(stxEvents(150), { eventsPage: (o) => (o === 100 ? json({}, status) : undefined) }).load();
    expect(r.state).toBe("unreachable");
    expect(r).not.toHaveProperty("gapOffset");
  });

  it("keeps Hiro's Retry-After on a rate-limited page", async () => {
    const r = await setup(stxEvents(150), {
      eventsPage: (o) => (o === 100 ? json({}, 429, { "Retry-After": "9" }) : undefined),
    }).load();
    expect(r).toMatchObject({ state: "unreachable", failure: { kind: "rate_limited", retryAfterSeconds: 9 } });
  });

  it("reports a page with no results array as unreachable", async () => {
    const r = await setup(stxEvents(10), { eventsPage: () => json({ nope: true }) }).load();
    expect(r).toMatchObject({ state: "unreachable", failure: { detail: "Hiro's events response has no results" } });
  });
});

describe("boundTxEventsGap", () => {
  const gap = (gapOffset = 100): TxEventsLoad => ({
    state: "unreachable",
    events: [],
    nextCursor: null,
    pages: 0,
    loadedOffsets: [],
    failure: { kind: "unavailable", detail: "gap" },
    gapOffset,
  });

  it("keeps a gap retryable and writes its first-hit time once", async () => {
    const kv = createMockKV();
    expect(await boundTxEventsGap(gap(), TXID, kv, 1_000)).toMatchObject({ state: "unreachable" });
    expect(await boundTxEventsGap(gap(), TXID, kv, 2_000)).toMatchObject({ state: "unreachable" });
    expect(JSON.parse((await kv.get(txEventsGapKey(TXID, 100)))!)).toEqual({ firstAt: 1_000 });
  });

  it("turns a gap final once it is TX_EVENT_GAP_MAX_AGE_MS old, however often it was retried", async () => {
    const kv = createMockKV();
    for (let t = 0; t < TX_EVENT_GAP_MAX_AGE_MS; t += 30_000) {
      expect((await boundTxEventsGap(gap(), TXID, kv, t)).state).toBe("unreachable");
    }
    expect(await boundTxEventsGap(gap(), TXID, kv, TX_EVENT_GAP_MAX_AGE_MS)).toMatchObject({
      state: "incomplete",
      detail: expect.stringContaining("no events page at event 100"),
    });
  });

  it("never turns a gap before the first page final (events index behind the tx)", async () => {
    const kv = createMockKV();
    expect((await boundTxEventsGap(gap(0), TXID, kv, 0)).state).toBe("unreachable");
    expect((await boundTxEventsGap(gap(0), TXID, kv, 10 * TX_EVENT_GAP_MAX_AGE_MS)).state).toBe("unreachable");
    expect(await kv.get(txEventsGapKey(TXID, 0))).toBeNull();
  });

  it("keys the record on the txid however it is written", () => {
    expect(txEventsGapKey("0xABCD", 100)).toBe(txEventsGapKey("abcd", 100));
  });

  it("clears the record at an offset once a page loads there", async () => {
    const kv = createMockKV();
    await boundTxEventsGap(gap(), TXID, kv, 0);
    await boundTxEventsGap({ state: "complete", events: [], nextCursor: null, pages: 1, loadedOffsets: [100] }, TXID, kv, 1);
    expect(await kv.get(txEventsGapKey(TXID, 100))).toBeNull();
    // A later lag at the same offset starts a fresh window.
    expect((await boundTxEventsGap(gap(), TXID, kv, TX_EVENT_GAP_MAX_AGE_MS)).state).toBe("unreachable");
  });

  it("never turns a non-gap failure final", async () => {
    const kv = createMockKV();
    const load: TxEventsLoad = {
      state: "unreachable",
      events: [],
      nextCursor: null,
      pages: 0,
      loadedOffsets: [],
      failure: { kind: "unavailable", detail: "Hiro returned HTTP 503" },
    };
    expect(await boundTxEventsGap(load, TXID, kv, 0)).toBe(load);
    expect(await boundTxEventsGap(load, TXID, kv, 10 * TX_EVENT_GAP_MAX_AGE_MS)).toBe(load);
  });

  it("stays retryable without KV or when KV fails", async () => {
    expect((await boundTxEventsGap(gap(), TXID, undefined)).state).toBe("unreachable");
    const broken = {
      get: async () => { throw new Error("kv down"); },
      put: async () => { throw new Error("kv down"); },
      delete: async () => {},
    };
    expect((await boundTxEventsGap(gap(), TXID, broken, 10 * TX_EVENT_GAP_MAX_AGE_MS)).state).toBe("unreachable");
  });
});
