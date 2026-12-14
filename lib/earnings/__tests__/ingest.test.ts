import { describe, it, expect, vi } from "vitest";
import {
  EARNINGS_FEEDS,
  fetchFirstFunder,
  inboundTransfer,
  walkFeed,
  type FeedState,
} from "../ingest";
import { getIndexState, setIndexState } from "../d1";
import { EARNINGS_HIRO_PAGE_LIMIT, EARNINGS_MAX_PAGES_PER_AGENT, FIRST_FUNDER_MAX_PAGES } from "../constants";
import { json, v3FtTransfer, v3StxTransfer, v3Tx, SBTC_ASSET } from "@/lib/hiro/__tests__/fake-hiro";
import type { HiroClient } from "@/lib/hiro/transactions";
import type { PrincipalTransfer } from "@/lib/hiro/principals";

const AGENT = "SP2AGENTAGENTAGENTAGENTAGENTAGENTAGENT1";
const PEER = "SP3PEERPEERPEERPEERPEERPEERPEERPEERPEE2";
const STX_FEED = EARNINGS_FEEDS.find((f) => f.key === "stx")!;
const SBTC_FEED = EARNINGS_FEEDS.find((f) => f.key === "sbtc")!;

/** A v3 transfer-list entry. */
function entry(height: number, eventIndex: number, sender: string | null, recipient: string | null, amount = 1000, time = 2_000_000 + height) {
  return {
    sender,
    recipient,
    amount: String(amount),
    transaction: { tx_id: `0x${height.toString(16).padStart(4, "0")}${eventIndex}`, event_index: eventIndex },
    block: { height, hash: "0x", time, time_iso: "" },
  };
}

/**
 * Fake of a v3 principal list: `entries` newest first, paged by an index
 * cursor (`cursor.next` = index of the next, older, page).
 */
function listPage(entries: unknown[], url: URL) {
  const limit = Number(url.searchParams.get("limit"));
  if (!(limit <= 50)) return json({ message: "querystring/limit must be <= 50" }, 400);
  const at = Number(url.searchParams.get("cursor") ?? 0);
  const results = entries.slice(at, at + limit);
  const end = at + results.length;
  return json({ total: entries.length, limit, cursor: { next: end < entries.length ? String(end) : null, previous: null, current: String(at) }, results });
}

function client(route: (url: URL) => Response | undefined): HiroClient & { calls: string[] } {
  const calls: string[] = [];
  return {
    apiBase: "https://api.hiro.so",
    calls,
    fetch: vi.fn(async (u: string) => {
      calls.push(u);
      return route(new URL(u)) ?? json({ error: `unexpected ${u}` }, 599);
    }),
  };
}

const fresh = (hwm = 0): FeedState => ({ hwm, cursor: null, top: 0 });

describe("inboundTransfer", () => {
  const t = (o: Partial<PrincipalTransfer>): PrincipalTransfer => ({
    txid: "0xaa", eventIndex: 7, sender: PEER, recipient: AGENT, amount: "500", blockHeight: 10, blockTime: 99, ...o,
  });

  it("keeps a transfer into the agent, keyed by Hiro's event index", () => {
    expect(inboundTransfer(t({}), AGENT, SBTC_FEED.info)).toEqual({
      txId: "0xaa", eventIndex: 7, senderStx: PEER, recipientAgentStx: AGENT, asset: "sbtc", amountRaw: 500, stxBlockHeight: 10, blockTime: 99,
    });
  });

  it("drops outbound, minted, self and zero transfers", () => {
    expect(inboundTransfer(t({ sender: AGENT, recipient: PEER }), AGENT, SBTC_FEED.info)).toBeNull();
    expect(inboundTransfer(t({ sender: null }), AGENT, SBTC_FEED.info)).toBeNull();
    expect(inboundTransfer(t({ sender: AGENT }), AGENT, SBTC_FEED.info)).toBeNull();
    expect(inboundTransfer(t({ amount: "0" }), AGENT, SBTC_FEED.info)).toBeNull();
  });
});

describe("walkFeed", () => {
  it("reads the v3 list for the asset and stops at the high-water mark", async () => {
    const entries = [entry(105, 0, PEER, AGENT), entry(104, 1, AGENT, PEER), entry(103, 2, PEER, AGENT), entry(100, 0, PEER, AGENT)];
    const c = client((u) => (u.pathname === `/extended/v3/principals/${AGENT}/transfers/ft/${encodeURIComponent(SBTC_ASSET)}` ? listPage(entries, u) : undefined));
    const w = await walkFeed(c, AGENT, SBTC_FEED, fresh(100), 0);
    expect(w.transfers.map((x) => [x.stxBlockHeight, x.eventIndex])).toEqual([[105, 0], [103, 2]]);
    expect(w.state).toEqual({ hwm: 105, cursor: null, top: 0 });
    expect(w.hiroCalls).toBe(1);
    expect(c.calls[0]).toContain(`limit=${EARNINGS_HIRO_PAGE_LIMIT}`);
  });

  it("reads STX from the inbound list", async () => {
    const c = client((u) => (u.pathname.endsWith("/transfers/stx/inbound") ? listPage([entry(5, 0, PEER, AGENT)], u) : undefined));
    const w = await walkFeed(c, AGENT, STX_FEED, fresh(), 0);
    expect(w.transfers).toMatchObject([{ asset: "stx", stxBlockHeight: 5 }]);
  });

  it("stops at the agent's join date", async () => {
    const entries = [entry(9, 0, PEER, AGENT, 1, 500), entry(8, 0, PEER, AGENT, 1, 100)];
    const c = client((u) => listPage(entries, u));
    const w = await walkFeed(c, AGENT, SBTC_FEED, fresh(), 300);
    expect(w.transfers.map((x) => x.stxBlockHeight)).toEqual([9]);
    expect(w.state.hwm).toBe(9);
  });

  it("resumes a walk deeper than the page cap from its cursor, then moves the mark to the newest block seen", async () => {
    const n = EARNINGS_HIRO_PAGE_LIMIT * EARNINGS_MAX_PAGES_PER_AGENT + 3;
    const entries = Array.from({ length: n }, (_, i) => entry(10_000 - i, 0, PEER, AGENT));
    const c = client((u) => listPage(entries, u));
    const first = await walkFeed(c, AGENT, SBTC_FEED, fresh(), 0);
    expect(first.hiroCalls).toBe(EARNINGS_MAX_PAGES_PER_AGENT);
    expect(first.state).toEqual({ hwm: 0, cursor: String(n - 3), top: 10_000 });
    const second = await walkFeed(c, AGENT, SBTC_FEED, first.state, 0);
    expect(second.transfers).toHaveLength(3);
    expect(second.state).toEqual({ hwm: 10_000, cursor: null, top: 0 });
  });

  it("keeps its progress when a page cannot be read, and moves no mark", async () => {
    const entries = Array.from({ length: EARNINGS_HIRO_PAGE_LIMIT + 5 }, (_, i) => entry(500 - i, 0, PEER, AGENT));
    const c = client((u) => (u.searchParams.get("cursor") ? json({}, 503) : listPage(entries, u)));
    const w = await walkFeed(c, AGENT, SBTC_FEED, fresh(10), 0);
    expect(w.failure).toMatchObject({ kind: "unavailable" });
    expect(w.transfers).toHaveLength(EARNINGS_HIRO_PAGE_LIMIT);
    expect(w.state).toEqual({ hwm: 10, cursor: String(EARNINGS_HIRO_PAGE_LIMIT), top: 500 });
  });

  it("drops a saved cursor Hiro refuses, keeping the mark and the newest block seen", async () => {
    const c = client(() => json({ statusCode: 400, message: "querystring/cursor must match pattern" }, 400));
    const w = await walkFeed(c, AGENT, SBTC_FEED, { hwm: 10, cursor: "stale", top: 90 }, 0);
    expect(w.failure).toMatchObject({ kind: "rejected" });
    expect(w.state).toEqual({ hwm: 10, cursor: null, top: 90 });
  });

  it("treats an entry missing a field as a failed read, not as no transfers", async () => {
    const c = client(() => json({ results: [{ sender: PEER, recipient: AGENT, amount: "1", transaction: { tx_id: "0x1" }, block: { height: 3, time: 1 } }], cursor: { next: null } }));
    const w = await walkFeed(c, AGENT, SBTC_FEED, fresh(), 0);
    expect(w.failure).toMatchObject({ kind: "unavailable" });
    expect(w.state).toEqual(fresh());
  });
});

describe("fetchFirstFunder", () => {
  const ADDR = AGENT;
  const txs = (n: number) => Array.from({ length: n }, (_, i) => ({ transaction: { tx_id: `0x${String(n - i).padStart(4, "0")}`, status: "success", type: "token_transfer" } }));
  const oldest = "0x0001";

  function hiro(history: unknown[], events: unknown[], txOverride?: Record<string, unknown>) {
    return client((u) => {
      if (u.pathname === `/extended/v3/principals/${ADDR}/transactions`) return listPage(history, u);
      if (u.pathname === `/extended/v3/transactions/${oldest}`) return json({ event_count: events.length, ...v3Tx({ tx_id: oldest, type: "token_transfer" }), ...txOverride });
      if (u.pathname === `/extended/v3/transactions/${oldest}/events`) return json({ total: events.length, cursor: { next: null }, results: events });
    });
  }

  it("walks the history to the oldest tx and takes the first transfer into the address", async () => {
    const c = hiro(txs(150), [v3StxTransfer(0, "SP_FAUCET", PEER, 1), v3StxTransfer(1, "SP_FUNDER", ADDR, 5), v3FtTransfer(2, "SP_OTHER", ADDR, 9)]);
    expect(await fetchFirstFunder(c, ADDR)).toEqual({ firstFunder: "SP_FUNDER", block: 1, status: "ok" });
  });

  it("counts an sBTC transfer as funding, not an untracked token", async () => {
    const c = hiro(txs(1), [v3FtTransfer(0, "SP_JUNK", ADDR, 9, "SP000.junk::junk"), v3FtTransfer(1, "SP_SBTC", ADDR, 9)]);
    expect(await fetchFirstFunder(c, ADDR)).toMatchObject({ firstFunder: "SP_SBTC", status: "ok" });
  });

  it("is none when the oldest tx brought nothing in", async () => {
    const c = hiro(txs(1), [v3StxTransfer(0, ADDR, PEER, 5)]);
    expect(await fetchFirstFunder(c, ADDR)).toMatchObject({ firstFunder: null, status: "none" });
  });

  it("is none, not failed, past the history cap, so it is not walked again every hour", async () => {
    const c = hiro(txs(FIRST_FUNDER_MAX_PAGES * 50 + 1), []);
    expect(await fetchFirstFunder(c, ADDR)).toMatchObject({ status: "none" });
    expect(c.calls).toHaveLength(FIRST_FUNDER_MAX_PAGES);
  });

  it("is failed when Hiro cannot be read", async () => {
    const c = client(() => json({}, 503));
    expect(await fetchFirstFunder(c, ADDR)).toMatchObject({ status: "failed" });
  });
});

describe("index state", () => {
  function db(row: Record<string, unknown> | null) {
    const runs: unknown[][] = [];
    return {
      runs,
      prepare: vi.fn(() => ({
        bind: vi.fn((...args: unknown[]) => ({
          first: vi.fn(async () => row),
          run: vi.fn(async () => {
            runs.push(args);
            return {};
          }),
        })),
      })),
    } as unknown as D1Database & { runs: unknown[][] };
  }

  it("starts every feed at the v1 mark when the v1 backfill was complete", async () => {
    const s = await getIndexState(db({ last_indexed_block: 777, backfill_complete: 1, feed_state: null }), AGENT);
    expect(s).toEqual({ stx: fresh(777), sbtc: fresh(777), aeusdc: fresh(777) });
  });

  it("starts from 0 for a new agent or an unfinished v1 backfill", async () => {
    expect((await getIndexState(db(null), AGENT)).sbtc).toEqual(fresh(0));
    expect((await getIndexState(db({ last_indexed_block: 5, backfill_complete: 0, feed_state: null }), AGENT)).stx).toEqual(fresh(0));
  });

  it("round-trips feed_state and keeps the v1 columns meaningful", async () => {
    const state = { stx: fresh(30), sbtc: { hwm: 10, cursor: "50", top: 90 }, aeusdc: fresh(20) };
    const d = db(null);
    await setIndexState(d, AGENT, state, 123);
    expect(d.runs[0]).toEqual([AGENT, 10, 0, 123, JSON.stringify(state)]);
    const back = await getIndexState(db({ last_indexed_block: 10, backfill_complete: 0, feed_state: JSON.stringify(state) }), AGENT);
    expect(back).toEqual(state);
  });

  it("refuses a feed_state it cannot read rather than guess a mark", async () => {
    await expect(getIndexState(db({ last_indexed_block: 1, backfill_complete: 1, feed_state: '{"stx":{"hwm":1}}' }), AGENT)).rejects.toThrow(/feed_state/);
  });
});
