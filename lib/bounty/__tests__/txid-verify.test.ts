import { describe, it, expect, vi } from "vitest";
import {
  bufferCV,
  serializeCV,
  someCV,
  standardPrincipalCV,
  uintCV,
  type ClarityValue,
} from "@stacks/transactions";
import { buildExpectedMemo, verifyPayoutTxid, type PayoutRecipient } from "../txid-verify";
import { SBTC_CONTRACT_MAINNET } from "../constants";
import { TX_EVENT_MAX, TX_EVENT_PAGE_SIZE } from "@/lib/hiro/tx-events";
import { fakeHiro, json, v3FtTransfer, v3Print, v3Tx, type V3Event } from "@/lib/hiro/__tests__/fake-hiro";
import type { BountyRecord, BountySubmission } from "../types";
import { createMockKV } from "@/lib/inbox/__tests__/kv-mock";

const BOUNTY_ID = "01HNX7TEST";
const POSTER_STX = "SP2C2YFP12AJZB4MABJBAJ55XECVS7E4PMMZ89YZR";
const SUBMITTER_STX = "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE";
const OTHER_STX = "SP229F3KDGJJ79DMAPHKYQD6KF6DXM2NPAKHZ51HR";

const argHex = (cv: ClarityValue) => `0x${serializeCV(cv)}`;

function makeBounty(overrides: Partial<BountyRecord> = {}): BountyRecord {
  return {
    id: BOUNTY_ID,
    posterBtcAddress: "bc1qposter",
    posterStxAddress: POSTER_STX,
    title: "t",
    description: "d",
    rewardSats: 5000,
    submissionCount: 1,
    createdAt: "2026-05-10T00:00:00Z",
    expiresAt: "2026-05-20T00:00:00Z",
    acceptedSubmissionId: "s1",
    acceptedAt: "2026-05-15T00:00:00Z",
    updatedAt: "2026-05-15T00:00:00Z",
    ...overrides,
  };
}

function makeSubmission(overrides: Partial<BountySubmission> = {}): BountySubmission {
  return {
    id: "s1",
    bountyId: BOUNTY_ID,
    submitterBtcAddress: "bc1qsubmitter",
    submitterStxAddress: SUBMITTER_STX,
    message: "here is my work",
    createdAt: "2026-05-12T00:00:00Z",
    ...overrides,
  };
}

/** The winner as a payout recipient; a solo winner is owed the whole reward. */
function winnerRecipient(amountSats = 5000): PayoutRecipient {
  const s = makeSubmission();
  return { btcAddress: s.submitterBtcAddress, stxAddress: s.submitterStxAddress, amountSats };
}

function memoArg(bountyId: string = BOUNTY_ID) {
  const expected = buildExpectedMemo(bountyId);
  return {
    name: "memo",
    type: "(optional (buff 34))",
    hex: argHex(someCV(bufferCV(expected.bytes))),
    repr: `(some ${expected.hex})`,
  };
}

function principalArg(name: string, address: string) {
  return { name, type: "principal", hex: argHex(standardPrincipalCV(address)), repr: `'${address}` };
}

// ---------------------------------------------------------------------------
// v3 fixtures: a tx body (served at /extended/v3/transactions/{id}) and the
// events Hiro serves from .../events. `args` is the very array inside
// `tx.contract_call.function_args`, so a test can swap an argument.
// ---------------------------------------------------------------------------

interface Spec {
  tx: Record<string, unknown>;
  events: V3Event[];
  args: Record<string, unknown>[];
}

function ftEvent(event_index: number, sender: string, recipient: string, amount: number): V3Event {
  return v3FtTransfer(event_index, sender, recipient, amount);
}

function memoPrint(event_index: number, contract_id: string, bountyId: string = BOUNTY_ID): V3Event {
  const expected = buildExpectedMemo(bountyId);
  return v3Print(event_index, contract_id, argHex(bufferCV(expected.bytes)), expected.hex);
}

function makeHiroTx(
  o: {
    status?: string;
    sender?: string;
    blockTime?: string | null;
    contractId?: string;
    functionName?: string;
    args?: Record<string, unknown>[];
    events?: V3Event[];
  } = {}
): Spec {
  const args = o.args ?? [
    { name: "amount", type: "uint", hex: argHex(uintCV(5000)), repr: "u5000" },
    principalArg("sender", POSTER_STX),
    principalArg("recipient", SUBMITTER_STX),
    memoArg(),
  ];
  return {
    tx: v3Tx({
      tx_id: "0xabc123",
      status: o.status,
      sender: o.sender ?? POSTER_STX,
      block_time_iso: o.blockTime === undefined ? "2026-05-16T00:00:00Z" : o.blockTime,
      contract_id: o.contractId,
      function_name: o.functionName,
      function_args: args,
    }),
    events: o.events ?? [ftEvent(0, POSTER_STX, SUBMITTER_STX, 5000), memoPrint(1, SBTC_CONTRACT_MAINNET)],
    args,
  };
}

type LaterPage = "fail" | "empty" | "rate-limited";

/** Serve a spec. `laterPage` replaces every events page after the first. */
function serve(spec: Spec, opts: { pageSize?: number; laterPage?: LaterPage } = {}) {
  return fakeHiro({
    tx: spec.tx,
    events: spec.events,
    pageSize: opts.pageSize,
    eventsPage: (offset) => {
      if (offset === 0 || !opts.laterPage) return undefined;
      if (opts.laterPage === "fail") return new Response("{}", { status: 503 });
      if (opts.laterPage === "rate-limited") {
        return new Response("{}", { status: 429, headers: { "Retry-After": "7" } });
      }
      return json({ total: spec.events.length, limit: 100, cursor: { next: null }, results: [] });
    },
  });
}

/** Answer every request with `status`. */
const statusFetch = (status: number) => vi.fn(async () => new Response("{}", { status }));

// A payout routed through a contract that forwards to `sbtc-token.transfer`.
// Event order modeled on a mainnet gasless transfer: fee to the wrapper, the
// wrapper's own print, the transfer to the winner, then the memo printed by
// `sbtc-token` right after it.
const WRAPPER = "SP229F3KDGJJ79DMAPHKYQD6KF6DXM2NPAKHZ51HR.gasless-transfer";

function makeRoutedTx(events?: V3Event[]): Spec {
  return makeHiroTx({
    contractId: WRAPPER,
    functionName: "transfer-stacks-to-stacks",
    args: [
      { name: "amount", type: "uint", hex: argHex(uintCV(5000)), repr: "u5000" },
      principalArg("recipient", SUBMITTER_STX),
      memoArg(),
      { name: "fee", type: "uint", hex: argHex(uintCV(10)), repr: "u10" },
    ],
    events: events ?? [
      ftEvent(0, POSTER_STX, WRAPPER, 10),
      memoPrint(1, WRAPPER, "fee-receipt"),
      ftEvent(2, POSTER_STX, SUBMITTER_STX, 5000),
      memoPrint(3, SBTC_CONTRACT_MAINNET),
      memoPrint(4, WRAPPER),
    ],
  });
}

function verify(
  fetchFn: ReturnType<typeof fakeHiro> | ReturnType<typeof statusFetch>,
  overrides: Partial<Parameters<typeof verifyPayoutTxid>[0]> = {}
) {
  return verifyPayoutTxid({
    txid: "0xabc",
    bounty: makeBounty(),
    recipients: [winnerRecipient()],
    fetchFn,
    ...overrides,
  });
}

async function verifyRouted(events?: V3Event[], bounty: BountyRecord = makeBounty()) {
  return verify(serve(makeRoutedTx(events)), { bounty, recipients: [winnerRecipient(bounty.rewardSats)] });
}

/** The routed tx, served `pageSize` events a page. */
async function verifyPaged(pageSize: number, laterPage?: LaterPage) {
  const fetchFn = serve(makeRoutedTx(), { pageSize, laterPage });
  return { r: await verify(fetchFn), fetchFn };
}

// Events that matter to no check, so a long transaction can bury the payout.
const noise = (index: number) => v3Print(index, "SP000.noise", "0x00");

/** A `count`-event direct transaction of noise with `placed` events at their indexes. */
function longTx(count: number, placed: Record<number, V3Event>, make: (events: V3Event[]) => Spec = (events) => makeHiroTx({ events })) {
  return make(Array.from({ length: count }, (_, i) => placed[i] ?? noise(i)));
}

const longRouted = (count: number, placed: Record<number, V3Event>) => longTx(count, placed, makeRoutedTx);

async function verifyLong(
  spec: Spec,
  overrides: Partial<Parameters<typeof verifyPayoutTxid>[0]> = {},
  laterPage?: LaterPage
) {
  const fetchFn = serve(spec, { laterPage });
  return { r: await verify(fetchFn, overrides), fetchFn };
}

describe("buildExpectedMemo", () => {
  it("encodes BNTY: + bountyId as ASCII bytes with 0x hex form", () => {
    const memo = buildExpectedMemo("01HNX7");
    expect(memo.ascii).toBe("BNTY:01HNX7");
    expect(memo.hex).toMatch(/^0x[0-9a-f]+$/);
    expect(memo.bytes).toBeInstanceOf(Uint8Array);
    expect(memo.bytes.length).toBe(11);
  });

  it("fits in 34 bytes for a 26-char ulid", () => {
    const memo = buildExpectedMemo("01HNX7ABCDEFGHJKMNPQRSTVWX");
    expect(memo.bytes.length).toBeLessThanOrEqual(34);
  });
});

describe("verifyPayoutTxid", () => {
  it("returns ok with canonicalTxid for a valid sBTC transfer", async () => {
    const r = await verify(serve(makeHiroTx()), { txid: "0xabc123" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.canonicalTxid).toBe("0xabc123");
      expect(r.blockTimeIso).toBe("2026-05-16T00:00:00Z");
    }
  });

  it("asks Hiro v3 for the tx with its function args, under a 0x-prefixed lowercase txid", async () => {
    const fetchFn = serve(makeHiroTx());
    const r = await verify(fetchFn, { txid: "ABC123" });
    expect(r.ok).toBe(true);
    const urls = (fetchFn.mock.calls as unknown as [string][]).map(([u]) => new URL(u));
    expect(urls[0].pathname).toBe("/extended/v3/transactions/0xabc123");
    expect(urls[0].searchParams.get("include")).toBe("function_args");
    // The events are a request of their own: the v3 tx carries none.
    expect(urls[1].pathname).toBe("/extended/v3/transactions/0xabc123/events");
    expect(urls[1].searchParams.get("limit")).toBe(String(TX_EVENT_PAGE_SIZE));
    expect(urls[1].searchParams.has("cursor")).toBe(false);
  });

  it("asks for each later events page with Hiro's cursor", async () => {
    const { fetchFn } = await verifyPaged(2);
    const cursors = (fetchFn.mock.calls as unknown as [string][])
      .map(([u]) => new URL(u))
      .filter((u) => u.pathname.endsWith("/events"))
      .map((u) => u.searchParams.get("cursor"));
    expect(cursors).toEqual([null, "2"]);
  });

  it("returns TX_NOT_FOUND on Hiro 404", async () => {
    const r = await verify(statusFetch(404), { txid: "0xdead" });
    expect(r).toEqual({
      ok: false,
      code: "TX_NOT_FOUND",
      message: expect.stringContaining("not found"),
    });
  });

  it("returns TX_NOT_CONFIRMED when status is pending", async () => {
    const r = await verify(serve(makeHiroTx({ status: "pending", blockTime: null })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("TX_NOT_CONFIRMED");
  });

  it("returns TX_FAILED on aborted transactions", async () => {
    const r = await verify(serve(makeHiroTx({ status: "abort_by_post_condition" })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("TX_FAILED");
  });

  it("returns HIRO_UNREACHABLE, naming the field, when a confirmed tx has no block time", async () => {
    const r = await verify(serve(makeHiroTx({ blockTime: null })));
    expect(r).toMatchObject({ ok: false, code: "HIRO_UNREACHABLE" });
    if (!r.ok) expect(r.message).toContain("block.time_iso");
  });

  it("returns WRONG_CONTRACT on a non-sBTC contract that moves no sBTC", async () => {
    const r = await verify(serve(makeHiroTx({ contractId: "SP000.other", args: [], events: [] })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("WRONG_CONTRACT");
  });

  it("returns MEMO_MISMATCH on a non-sBTC contract whose sBTC transfer carries no memo", async () => {
    const r = await verify(
      serve(makeHiroTx({ contractId: "SP000.other", args: [], events: [ftEvent(0, POSTER_STX, SUBMITTER_STX, 5000)] }))
    );
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MEMO_MISMATCH");
  });

  it("returns ok for a payout routed through a contract that forwards to sbtc-token.transfer", async () => {
    const r = await verifyRouted();
    expect(r).toMatchObject({ ok: true, canonicalTxid: "0xabc123" });
  });

  it("routed: returns MEMO_MISMATCH when only the wrapper prints the bounty memo", async () => {
    const r = await verifyRouted([
      ftEvent(0, POSTER_STX, SUBMITTER_STX, 5000),
      memoPrint(1, SBTC_CONTRACT_MAINNET, "something-else"),
      memoPrint(2, WRAPPER),
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MEMO_MISMATCH");
  });

  it("routed: returns MEMO_MISMATCH when the sbtc-token memo belongs to another transfer", async () => {
    const r = await verifyRouted([
      ftEvent(0, POSTER_STX, SUBMITTER_STX, 5000),
      ftEvent(1, POSTER_STX, OTHER_STX, 1),
      memoPrint(2, SBTC_CONTRACT_MAINNET),
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MEMO_MISMATCH");
  });

  it("routed: returns WRONG_RECIPIENT when the wrapper pays from its own balance", async () => {
    const r = await verifyRouted([ftEvent(0, WRAPPER, SUBMITTER_STX, 5000), memoPrint(1, SBTC_CONTRACT_MAINNET)]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("WRONG_RECIPIENT");
  });

  it("routed: returns AMOUNT_TOO_LOW when the transfer to the winner is below the reward", async () => {
    const r = await verifyRouted(undefined, makeBounty({ rewardSats: 10000 }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("AMOUNT_TOO_LOW");
  });

  it("routed: reads the events past the first page to find the payout", async () => {
    const { r } = await verifyPaged(2);
    expect(r).toMatchObject({ ok: true, canonicalTxid: "0xabc123" });
  });

  it("routed: reads the memo print when it starts the next page", async () => {
    const { r } = await verifyPaged(3);
    expect(r).toMatchObject({ ok: true, canonicalTxid: "0xabc123" });
  });

  it("returns HIRO_UNREACHABLE when a later page of events fails", async () => {
    const { r } = await verifyPaged(2, "fail");
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("HIRO_UNREACHABLE");
  });

  it("accepts a payout at the start of a 600-event tx without reading a second page", async () => {
    const { r, fetchFn } = await verifyLong(longTx(600, { 3: ftEvent(3, POSTER_STX, SUBMITTER_STX, 5000) }));
    expect(r).toMatchObject({ ok: true, canonicalTxid: "0xabc123" });
    expect(fetchFn).toHaveBeenCalledTimes(2); // the tx + the first events page
  });

  it("accepts a routed payout at the start of a 600-event tx without reading a second page", async () => {
    const { r, fetchFn } = await verifyLong(
      longRouted(600, {
        3: ftEvent(3, POSTER_STX, SUBMITTER_STX, 5000),
        4: memoPrint(4, SBTC_CONTRACT_MAINNET),
      })
    );
    expect(r).toMatchObject({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("accepts a payout on the first page when a later page would fail or be rate-limited", async () => {
    const tx = longTx(150, { 3: ftEvent(3, POSTER_STX, SUBMITTER_STX, 5000) });
    for (const mode of ["fail", "rate-limited"] as const) {
      const { r, fetchFn } = await verifyLong(tx, {}, mode);
      expect(r).toMatchObject({ ok: true });
      expect(fetchFn).toHaveBeenCalledTimes(2);
    }
  });

  it("does not refuse a small transfer to the winner on page 1 while the payout is on page 2", async () => {
    const { r, fetchFn } = await verifyLong(
      longTx(150, {
        0: ftEvent(0, POSTER_STX, SUBMITTER_STX, 1),
        120: ftEvent(120, POSTER_STX, SUBMITTER_STX, 5000),
      })
    );
    expect(r).toMatchObject({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("routed: loads the next page when the payout ends page 1 and its memo starts page 2", async () => {
    const { r, fetchFn } = await verifyLong(
      longRouted(150, {
        99: ftEvent(99, POSTER_STX, SUBMITTER_STX, 5000),
        100: memoPrint(100, SBTC_CONTRACT_MAINNET),
      })
    );
    expect(r).toMatchObject({ ok: true });
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it("returns EVENTS_TRUNCATED after the first 500 events hold no payout", async () => {
    const { r, fetchFn } = await verifyLong(longTx(600, { 550: ftEvent(550, POSTER_STX, SUBMITTER_STX, 5000) }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("EVENTS_TRUNCATED");
    expect(fetchFn).toHaveBeenCalledTimes(1 + TX_EVENT_MAX / TX_EVENT_PAGE_SIZE);
  });

  it("routed EVENTS_TRUNCATED with nothing tied to the bounty in the read events is not linked", async () => {
    const { r } = await verifyLong(longRouted(600, {}));
    expect(r).toMatchObject({ ok: false, code: "EVENTS_TRUNCATED", eventsUnread: true, linked: false });
  });

  it("routed EVENTS_TRUNCATED is linked by a short transfer from the poster to an unpaid member", async () => {
    const { r } = await verifyLong(longRouted(600, { 7: ftEvent(7, POSTER_STX, SUBMITTER_STX, 1) }));
    expect(r).toMatchObject({ ok: false, code: "EVENTS_TRUNCATED", linked: true });
  });

  it("routed EVENTS_TRUNCATED is linked by this bounty's memo on a poster transfer to anyone", async () => {
    const { r } = await verifyLong(
      longRouted(600, {
        7: ftEvent(7, POSTER_STX, OTHER_STX, 1),
        8: memoPrint(8, SBTC_CONTRACT_MAINNET),
      })
    );
    expect(r).toMatchObject({ ok: false, code: "EVENTS_TRUNCATED", linked: true });
  });

  it("routed EVENTS_TRUNCATED is not linked by another bounty's memo", async () => {
    const { r } = await verifyLong(
      longRouted(600, {
        7: ftEvent(7, POSTER_STX, OTHER_STX, 1),
        8: memoPrint(8, SBTC_CONTRACT_MAINNET, "mzzzzzzz0000000000000"),
      })
    );
    expect(r).toMatchObject({ ok: false, code: "EVENTS_TRUNCATED", linked: false });
  });

  it("direct EVENTS_TRUNCATED is always linked (recipient and memo are checked from the args)", async () => {
    const { r } = await verifyLong(longTx(600, {}));
    expect(r).toMatchObject({ ok: false, code: "EVENTS_TRUNCATED", eventsUnread: true, linked: true });
  });

  it("marks a later page failing before any member is found as an events read failure", async () => {
    const { r } = await verifyLong(longRouted(150, {}), {}, "fail");
    expect(r).toMatchObject({ ok: false, code: "HIRO_UNREACHABLE", eventsUnread: true, linked: false });
  });

  it("marks a later page rate-limited before any member is found as an events read failure", async () => {
    const { r } = await verifyLong(longRouted(150, {}), {}, "rate-limited");
    expect(r).toMatchObject({ ok: false, code: "RATE_LIMITED", eventsUnread: true });
  });

  it("a tx lookup failure is not an events read failure", async () => {
    const r = await verify(statusFetch(503));
    expect(r).toMatchObject({ ok: false, code: "HIRO_UNREACHABLE" });
    expect(r).not.toHaveProperty("eventsUnread");
  });

  it("an events index behind the tx (first events page 404) is a retryable events read failure", async () => {
    const spec = makeRoutedTx();
    const fetchFn = fakeHiro({
      tx: spec.tx,
      events: spec.events,
      eventsPage: () => new Response("{}", { status: 404 }),
    });
    const r = await verify(fetchFn);
    expect(r).toMatchObject({ ok: false, code: "HIRO_UNREACHABLE", eventsUnread: true });
  });

  it("EVENTS_TRUNCATED tells the poster not to pay again", async () => {
    const { r } = await verifyLong(longTx(600, {}));
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.message).toContain("Do not pay the winner again");
      expect(r.message).not.toMatch(/of its own/);
    }
  });

  it("maps a Hiro 400 on the txid to a final TX_NOT_FOUND, and a 5xx to HIRO_UNREACHABLE", async () => {
    for (const [status, code] of [
      [400, "TX_NOT_FOUND"],
      [503, "HIRO_UNREACHABLE"],
    ] as const) {
      const r = await verify(statusFetch(status), { txid: "not-hex" });
      expect(r.ok).toBe(false);
      if (!r.ok) expect(r.code).toBe(code);
    }
  });

  it("an FT transfer event missing a field ends the read as EVENTS_TRUNCATED, never skipped", async () => {
    const broken: V3Event = {
      event_index: 0,
      type: "ft_asset",
      ft_asset: { type: "transfer", asset_identifier: `${SBTC_CONTRACT_MAINNET}::sbtc-token`, sender: POSTER_STX, recipient: SUBMITTER_STX },
    };
    const r = await verifyRouted([broken, memoPrint(1, SBTC_CONTRACT_MAINNET)]);
    expect(r).toMatchObject({ ok: false, code: "EVENTS_TRUNCATED", eventsUnread: true, linked: true });
  });

  it("a print event missing its value ends the read as EVENTS_TRUNCATED", async () => {
    const broken: V3Event = {
      event_index: 1,
      type: "contract_log",
      contract_log: { contract_id: SBTC_CONTRACT_MAINNET, topic: "print" },
    };
    const r = await verifyRouted([ftEvent(0, POSTER_STX, SUBMITTER_STX, 5000), broken]);
    expect(r).toMatchObject({ ok: false, code: "EVENTS_TRUNCATED", eventsUnread: true });
  });

  it("returns RATE_LIMITED with Retry-After when a later page is rate-limited before any payout", async () => {
    const res = new Response("{}", { status: 429, headers: { "Retry-After": "7" } });
    const cancel = vi.spyOn(res.body!, "cancel");
    const spec = longTx(150, {});
    const fetchFn = fakeHiro({ tx: spec.tx, events: spec.events, eventsPage: (offset) => (offset > 0 ? res : undefined) });
    const r = await verify(fetchFn);
    expect(r).toMatchObject({ ok: false, code: "RATE_LIMITED", retryAfterSeconds: 7 });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("returns RATE_LIMITED with a 30 second default when the first fetch is rate-limited", async () => {
    const r = await verify(statusFetch(429));
    expect(r).toMatchObject({ ok: false, code: "RATE_LIMITED", retryAfterSeconds: 30 });
  });

  it("stops at the page request cap when Hiro serves one event per page", async () => {
    const fetchFn = serve(longTx(600, {}), { pageSize: 1 });
    const r = await verify(fetchFn);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("EVENTS_TRUNCATED");
    expect(fetchFn).toHaveBeenCalledTimes(1 + Math.ceil(TX_EVENT_MAX / TX_EVENT_PAGE_SIZE));
  });

  it("returns WRONG_SENDER from a 450-event tx without reading any events", async () => {
    const spec = longTx(450, {}, (events) => makeHiroTx({ sender: OTHER_STX, events }));
    const { r, fetchFn } = await verifyLong(spec);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("WRONG_SENDER");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("returns WRONG_RECIPIENT from the transfer args of a 450-event tx without reading any events", async () => {
    const spec = longTx(450, {});
    spec.args[2] = principalArg("recipient", OTHER_STX);
    const { r, fetchFn } = await verifyLong(spec);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("WRONG_RECIPIENT");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("returns TX_TOO_OLD from a 450-event tx without reading any events", async () => {
    const spec = longTx(450, {}, (events) => makeHiroTx({ blockTime: "2026-05-10T00:00:00Z", events }));
    const { r, fetchFn } = await verifyLong(spec, { bounty: makeBounty({ acceptedAt: "2026-05-20T00:00:00Z" }) });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("TX_TOO_OLD");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("returns MEMO_MISMATCH from the transfer args of a 450-event direct tx without reading any events", async () => {
    const spec = longTx(450, {});
    spec.args[3] = memoArg("DIFFERENT_BOUNTY");
    const { r, fetchFn } = await verifyLong(spec);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MEMO_MISMATCH");
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  // Hiro gives a mint no sender, so this event shape does not occur; the test
  // pins the explicit transfer-type check.
  it("routed: ignores an sBTC FT event that is not a transfer", async () => {
    const mint = ftEvent(0, POSTER_STX, SUBMITTER_STX, 5000);
    (mint.ft_asset as Record<string, unknown>).type = "mint";
    const r = await verifyRouted([mint, memoPrint(1, SBTC_CONTRACT_MAINNET)]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("WRONG_CONTRACT");
  });

  it("returns WRONG_FUNCTION when function_name is not 'transfer'", async () => {
    const r = await verify(serve(makeHiroTx({ functionName: "mint" })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("WRONG_FUNCTION");
  });

  it("returns WRONG_SENDER when the tx sender doesn't match poster", async () => {
    const r = await verify(serve(makeHiroTx({ sender: OTHER_STX })));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("WRONG_SENDER");
  });

  it("returns WRONG_RECIPIENT when recipient principal doesn't match winner", async () => {
    const spec = makeHiroTx();
    spec.args[2] = principalArg("recipient", OTHER_STX);
    const r = await verify(serve(spec));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("WRONG_RECIPIENT");
  });

  it("returns AMOUNT_TOO_LOW when amount < rewardSats", async () => {
    const r = await verify(serve(makeHiroTx()), {
      bounty: makeBounty({ rewardSats: 10000 }),
      recipients: [winnerRecipient(10000)],
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("AMOUNT_TOO_LOW");
  });

  it("returns MEMO_MISMATCH when memo doesn't bind to this bountyId", async () => {
    const spec = makeHiroTx();
    spec.args[3] = memoArg("DIFFERENT_BOUNTY");
    const r = await verify(serve(spec));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MEMO_MISMATCH");
  });

  it("returns MEMO_MISMATCH when wallet zero-pads the memo to the (buff 34) max", async () => {
    // Some wallets fill (buff 34) up to its max length with trailing zeros
    // instead of sending the exact 31 bytes. The verifier must reject this
    // so the byte-exact memo contract stays crisp.
    const spec = makeHiroTx();
    const expected = buildExpectedMemo(BOUNTY_ID);
    const padded = new Uint8Array(34);
    padded.set(expected.bytes, 0);
    spec.args[3] = {
      name: "memo",
      type: "(optional (buff 34))",
      hex: argHex(someCV(bufferCV(padded))),
      repr: "(some padded)",
    };
    const r = await verify(serve(spec));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("MEMO_MISMATCH");
  });

  it("returns TX_TOO_OLD when tx happened before acceptance", async () => {
    const r = await verify(serve(makeHiroTx({ blockTime: "2026-05-10T00:00:00Z" })), {
      bounty: makeBounty({ acceptedAt: "2026-05-20T00:00:00Z" }),
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("TX_TOO_OLD");
  });

  it("prefers the Stacks block time over an older Bitcoin block time", async () => {
    // Real-world scenario: a Stacks tx broadcast after the bounty was
    // accepted lands in a Stacks block whose burn anchor (Bitcoin block)
    // started ~10 min earlier. Using the Bitcoin block time falsely rejects
    // legitimate payouts. The verifier must use the Stacks block time.
    const spec = makeHiroTx();
    spec.tx.block = { height: 1, time_iso: "2026-05-16T13:05:16Z" }; // 3 min after accept
    spec.tx.bitcoin_block = { height: 1, time_iso: "2026-05-16T12:56:29Z" }; // 5 min before accept
    const r = await verify(serve(spec), { bounty: makeBounty({ acceptedAt: "2026-05-16T13:01:58Z" }) });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.blockTimeIso).toBe("2026-05-16T13:05:16Z");
  });

  it("returns HIRO_UNREACHABLE on fetch throw", async () => {
    const r = await verifyPayoutTxid({
      txid: "0xabc",
      bounty: makeBounty(),
      recipients: [winnerRecipient()],
      fetchFn: (() => {
        throw new Error("network");
      }) as unknown as typeof fetch,
    });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.code).toBe("HIRO_UNREACHABLE");
  });
});

describe("verifyPayoutTxid: which Hiro answers are final (#1146)", () => {
  const laterPageStatus = (status: number, spec: Spec = longTx(150, {})) =>
    fakeHiro({
      tx: spec.tx,
      events: spec.events,
      eventsPage: (offset) => (offset > 0 ? new Response("{}", { status }) : undefined),
    });

  it("keeps a later page that is empty retryable (HIRO_UNREACHABLE)", async () => {
    const { r } = await verifyPaged(2, "empty");
    expect(r).toMatchObject({ ok: false, code: "HIRO_UNREACHABLE" });
  });

  // The tx was found, so Hiro having no events page (400 "Transaction not
  // found", 404, 422) is its index catching up, not a final answer.
  it.each([400, 401, 403, 404, 408, 422])("keeps a later page %i retryable (HIRO_UNREACHABLE)", async (status) => {
    const r = await verify(laterPageStatus(status));
    expect(r).toMatchObject({ ok: false, code: "HIRO_UNREACHABLE", eventsUnread: true });
  });

  it.each([401, 403, 408])("maps a %i on the txid to HIRO_UNREACHABLE, not TX_NOT_FOUND", async (status) => {
    const r = await verify(statusFetch(status));
    expect(r).toMatchObject({ ok: false, code: "HIRO_UNREACHABLE" });
  });

  it("sends the Hiro API key on every request", async () => {
    const fetchFn = serve(makeRoutedTx(), { pageSize: 2 });
    const r = await verify(fetchFn, { hiroApiKey: "test-key" });
    expect(r).toMatchObject({ ok: true });
    expect(fetchFn.mock.calls.length).toBeGreaterThan(1);
    for (const [, init] of fetchFn.mock.calls as unknown as [string, RequestInit][]) {
      expect(new Headers(init.headers).get("x-api-key")).toBe("test-key");
    }
  });
});

describe("verifyPayoutTxid: a gap that never heals still ends (#1146 follow-up)", () => {
  const verifyAt = (fetchFn: ReturnType<typeof fakeHiro>, kv: KVNamespace, at: string) =>
    verify(fetchFn, { kv, now: new Date(at) });
  const withLaterPage = (laterPage: LaterPage) => serve(longTx(150, {}), { laterPage });

  it("keeps an empty later page retryable for 15 minutes, then returns EVENTS_TRUNCATED", async () => {
    const kv = createMockKV();
    expect(await verifyAt(withLaterPage("empty"), kv, "2026-05-16T00:00:00Z")).toMatchObject({ code: "HIRO_UNREACHABLE" });
    expect(await verifyAt(withLaterPage("empty"), kv, "2026-05-16T00:14:30Z")).toMatchObject({ code: "HIRO_UNREACHABLE" });
    const r = await verifyAt(withLaterPage("empty"), kv, "2026-05-16T00:15:00Z");
    expect(r).toMatchObject({ code: "EVENTS_TRUNCATED" });
    if (!r.ok) expect(r.message).toMatch(/Do not pay the winner again/);
  });

  it("keeps a routed later page 400 retryable for 15 minutes, then a linked EVENTS_TRUNCATED", async () => {
    const kv = createMockKV();
    const spec = longRouted(150, {});
    const fetchFn = () =>
      fakeHiro({
        tx: spec.tx,
        events: spec.events,
        eventsPage: (offset) => (offset > 0 ? new Response("{}", { status: 400 }) : undefined),
      });
    expect(await verifyAt(fetchFn(), kv, "2026-05-16T00:00:00Z")).toMatchObject({ code: "HIRO_UNREACHABLE" });
    expect(await verifyAt(fetchFn(), kv, "2026-05-16T00:15:00Z")).toMatchObject({
      ok: false,
      code: "EVENTS_TRUNCATED",
      eventsUnread: true,
      linked: true,
    });
  });

  it("never turns a later-page 5xx final", async () => {
    const kv = createMockKV();
    expect(await verifyAt(withLaterPage("fail"), kv, "2026-05-16T00:00:00Z")).toMatchObject({ code: "HIRO_UNREACHABLE" });
    expect(await verifyAt(withLaterPage("fail"), kv, "2026-05-17T00:00:00Z")).toMatchObject({ code: "HIRO_UNREACHABLE" });
  });
});

// ---------------------------------------------------------------------------
// Team payouts: every member is paid directly and checked on its own.
// ---------------------------------------------------------------------------

describe("verifyPayoutTxid team payouts", () => {
  // 5000 sats split across lead (SUBMITTER_STX) + partner (OTHER_STX).
  const lead: PayoutRecipient = { btcAddress: "bc1qlead", stxAddress: SUBMITTER_STX, amountSats: 2500 };
  const partner: PayoutRecipient = { btcAddress: "bc1qpartner", stxAddress: OTHER_STX, amountSats: 2500 };

  function verifyTeam(events: V3Event[], recipients: PayoutRecipient[] = [lead, partner]) {
    return verify(serve(makeRoutedTx(events)), { recipients });
  }

  it("one batch tx pays both members, each with its own bound memo", async () => {
    const r = await verifyTeam([
      ftEvent(0, POSTER_STX, SUBMITTER_STX, 2500),
      memoPrint(1, SBTC_CONTRACT_MAINNET),
      ftEvent(2, POSTER_STX, OTHER_STX, 2500),
      memoPrint(3, SBTC_CONTRACT_MAINNET),
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.matched.map((m) => [m.btcAddress, m.eventIndex])).toEqual([
        ["bc1qlead", 0],
        ["bc1qpartner", 2],
      ]);
      expect(r.underpaid).toEqual([]);
    }
  });

  it("paying the lead the whole reward pays only the lead, never the partner", async () => {
    const r = await verifyTeam([ftEvent(0, POSTER_STX, SUBMITTER_STX, 5000), memoPrint(1, SBTC_CONTRACT_MAINNET)]);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.matched.map((m) => m.btcAddress)).toEqual(["bc1qlead"]);
  });

  it("records the member paid in full and reports the one underpaid", async () => {
    const r = await verifyTeam([
      ftEvent(0, POSTER_STX, SUBMITTER_STX, 2500),
      memoPrint(1, SBTC_CONTRACT_MAINNET),
      ftEvent(2, POSTER_STX, OTHER_STX, 1000),
      memoPrint(3, SBTC_CONTRACT_MAINNET),
    ]);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.matched.map((m) => m.btcAddress)).toEqual(["bc1qlead"]);
      expect(r.underpaid).toEqual([{ btcAddress: "bc1qpartner", amount: 1000, required: 2500 }]);
    }
  });

  it("does not count a member transfer whose memo is not bound to it", async () => {
    const r = await verifyTeam([ftEvent(0, POSTER_STX, OTHER_STX, 2500), memoPrint(1, WRAPPER)], [partner]);
    expect(r).toMatchObject({ ok: false, code: "MEMO_MISMATCH" });
  });

  it("refuses AMOUNT_TOO_LOW when the only member transfer is short of their share", async () => {
    const r = await verifyTeam([ftEvent(0, POSTER_STX, OTHER_STX, 1000), memoPrint(1, SBTC_CONTRACT_MAINNET)], [partner]);
    expect(r).toMatchObject({ ok: false, code: "AMOUNT_TOO_LOW" });
  });

  it("refuses a transfer to an address that is not an unpaid member", async () => {
    // Lead already paid, so only the partner is still owed.
    const r = await verifyTeam([ftEvent(0, POSTER_STX, SUBMITTER_STX, 2500), memoPrint(1, SBTC_CONTRACT_MAINNET)], [partner]);
    expect(r).toMatchObject({ ok: false, code: "WRONG_RECIPIENT" });
  });

  it("refuses a team payment sent by someone other than the poster", async () => {
    const r = await verifyTeam([ftEvent(0, OTHER_STX, SUBMITTER_STX, 2500), memoPrint(1, SBTC_CONTRACT_MAINNET)]);
    expect(r).toMatchObject({ ok: false, code: "WRONG_RECIPIENT" });
  });

  it("a direct transfer pays exactly the member it names, checked against that member's share", async () => {
    const r = await verify(serve(makeHiroTx({ events: [ftEvent(0, POSTER_STX, SUBMITTER_STX, 2500)] })), {
      recipients: [lead, partner],
    });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.matched.map((m) => m.btcAddress)).toEqual(["bc1qlead"]);
  });
});

describe("verifyPayoutTxid underpaid only counts this bounty's transfers", () => {
  it("a smaller transfer to a member for ANOTHER bounty is not reported as underpaid here", async () => {
    const partner: PayoutRecipient = { btcAddress: "bc1qpartner", stxAddress: OTHER_STX, amountSats: 2500 };
    const r = await verify(
      serve(makeRoutedTx([ftEvent(0, POSTER_STX, OTHER_STX, 1000), memoPrint(1, SBTC_CONTRACT_MAINNET, "01HNX7OTHER")])),
      { recipients: [partner] }
    );
    // Not AMOUNT_TOO_LOW: the only transfer to the partner is bound to another bounty.
    expect(r).toMatchObject({ ok: false, code: "MEMO_MISMATCH" });
  });
});

describe("verifyPayoutTxid records proven team payouts when a later page fails", () => {
  const lead: PayoutRecipient = { btcAddress: "bc1qlead", stxAddress: SUBMITTER_STX, amountSats: 2500 };
  const partner: PayoutRecipient = { btcAddress: "bc1qpartner", stxAddress: OTHER_STX, amountSats: 2500 };
  // The lead's payout is on page 0; the tx has 150 events, so the verifier
  // keeps paging for the partner, and page 1 keeps failing.
  const filler = Array.from({ length: 146 }, (_, i) => v3Print(i + 4, WRAPPER, "0x00"));
  const tx = makeRoutedTx([
    ftEvent(0, POSTER_STX, SUBMITTER_STX, 2500),
    memoPrint(1, SBTC_CONTRACT_MAINNET),
    ftEvent(2, POSTER_STX, WRAPPER, 10),
    memoPrint(3, WRAPPER, "fee"),
    ...filler,
  ]);

  it("returns the payout proven on the loaded page instead of HIRO_UNREACHABLE", async () => {
    const r = await verify(serve(tx, { laterPage: "fail" }), { recipients: [lead, partner] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.matched.map((m) => m.btcAddress)).toEqual(["bc1qlead"]);
  });

  it("stays retryable when nothing is proven yet", async () => {
    const r = await verify(serve(tx, { laterPage: "fail" }), { recipients: [partner] });
    expect(r).toMatchObject({ ok: false, code: "HIRO_UNREACHABLE" });
  });

  it("flags the proven result as incomplete, so the partner is not reported as unpaid (#1157)", async () => {
    const r = await verify(serve(tx, { laterPage: "fail" }), { recipients: [lead, partner] });
    expect(r).toMatchObject({ ok: true, eventsIncomplete: "retryable" });
  });

  it("carries Hiro's Retry-After on a proven result when the later page was rate-limited", async () => {
    const r = await verify(serve(tx, { laterPage: "rate-limited" }), { recipients: [lead, partner] });
    expect(r).toMatchObject({ ok: true, eventsIncomplete: "retryable", retryAfterSeconds: 7 });
  });

  it("flags a truncated read as final, since retrying reads the same events", async () => {
    const long = longRouted(600, {
      0: ftEvent(0, POSTER_STX, SUBMITTER_STX, 2500),
      1: memoPrint(1, SBTC_CONTRACT_MAINNET),
    });
    const r = await verify(serve(long), { recipients: [lead, partner] });
    expect(r).toMatchObject({ ok: true, eventsIncomplete: "final" });
    if (r.ok) expect(r.retryAfterSeconds).toBeUndefined();
  });

  it("does not flag a result whose events were read in full", async () => {
    const r = await verify(serve(tx), { recipients: [lead, partner] });
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.eventsIncomplete).toBeUndefined();
  });

  it("AMOUNT_TOO_LOW tells the poster not to send a top-up", async () => {
    const r = await verify(
      serve(makeRoutedTx([ftEvent(0, POSTER_STX, OTHER_STX, 900), memoPrint(1, SBTC_CONTRACT_MAINNET)])),
      { recipients: [partner] }
    );
    expect(r).toMatchObject({ ok: false, code: "AMOUNT_TOO_LOW" });
    if (!r.ok) expect(r.message).toMatch(/do not send a top-up/);
  });
});
