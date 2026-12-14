import { afterEach, describe, expect, it, vi } from "vitest";
import { noneCV, serializeCV, standardPrincipalCV, uintCV, type ClarityValue } from "@stacks/transactions";
import { verifyTxidPayment } from "../x402-verify";
import { INBOX_PRICE_SATS, SBTC_CONTRACTS } from "../constants";
import { TX_EVENT_MAX, TX_EVENT_PAGE_SIZE, type TxEvent } from "@/lib/hiro/tx-events";
import type { StacksTx } from "@/lib/hiro/transactions";
import { fakeHiro, json, v3FtTransfer, v3Print, v3Tx, type V3Event } from "@/lib/hiro/__tests__/fake-hiro";
import { createMockKV } from "./kv-mock";

const SBTC = `${SBTC_CONTRACTS.mainnet.address}.${SBTC_CONTRACTS.mainnet.name}`;
const PAYER = "SP2C2YFP12AJZB4MABJBAJ55XECVS7E4PMMZ89YZR";
const RECIPIENT = "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE";
const OTHER = "SP229F3KDGJJ79DMAPHKYQD6KF6DXM2NPAKHZ51HR";
const WRAPPER = `${OTHER}.gasless-transfer`;
const TXID = "ab".repeat(32);

const hex = (cv: ClarityValue) => `0x${serializeCV(cv)}`;
const ftEvent = (event_index: number, sender: string, recipient: string, amount: number) =>
  v3FtTransfer(event_index, sender, recipient, amount);

function directTx() {
  return v3Tx({
    tx_id: `0x${TXID}`,
    sender: PAYER,
    contract_id: SBTC,
    function_name: "transfer",
    function_args: [
      { name: "amount", type: "uint", hex: hex(uintCV(INBOX_PRICE_SATS)), repr: `u${INBOX_PRICE_SATS}` },
      { name: "sender", type: "principal", hex: hex(standardPrincipalCV(PAYER)), repr: `'${PAYER}` },
      { name: "recipient", type: "principal", hex: hex(standardPrincipalCV(RECIPIENT)), repr: `'${RECIPIENT}` },
      { name: "memo", type: "(optional (buff 34))", hex: hex(noneCV()), repr: "none" },
    ],
  });
}

// A payment routed through a contract that forwards to `sbtc-token.transfer`:
// the fee to the wrapper comes first, the payment to the recipient after it.
function routedTx() {
  return v3Tx({
    tx_id: `0x${TXID}`,
    sender: PAYER,
    contract_id: WRAPPER,
    function_name: "transfer-stacks-to-stacks",
    function_args: [
      { name: "amount", type: "uint", hex: hex(uintCV(INBOX_PRICE_SATS)), repr: `u${INBOX_PRICE_SATS}` },
      { name: "recipient", type: "principal", hex: hex(standardPrincipalCV(RECIPIENT)), repr: `'${RECIPIENT}` },
      { name: "memo", type: "(optional (buff 34))", hex: hex(noneCV()), repr: "none" },
      { name: "fee", type: "uint", hex: hex(uintCV(10)), repr: "u10" },
    ],
  });
}

// `count` events that no check looks at, with `placed` ones at their indexes.
function longEvents(count: number, placed: Record<number, V3Event>): V3Event[] {
  return Array.from({ length: count }, (_, i) => placed[i] ?? v3Print(i, `${OTHER}.noise`, "0x09"));
}

/** Stub Hiro with a tx and its events (pages of 100, or `pageSize`). */
function stubHiro(
  tx: Record<string, unknown>,
  events: V3Event[] = [],
  opts: { pageSize?: number; laterPage?: () => Response | undefined; txResponse?: () => Response | undefined } = {}
) {
  const fetchMock = fakeHiro({
    tx,
    events,
    pageSize: opts.pageSize,
    txResponse: opts.txResponse,
    eventsPage: (offset) => (offset > 0 ? opts.laterPage?.() : undefined),
  });
  vi.stubGlobal("fetch", fetchMock);
  return fetchMock;
}

const urlOf = (call: unknown[]) => String(call[0]);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("verifyTxidPayment", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("accepts a direct sbtc-token.transfer", async () => {
    stubHiro(directTx(), [ftEvent(0, PAYER, RECIPIENT, INBOX_PRICE_SATS)]);
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: true, payerStxAddress: PAYER, paymentTxid: TXID });
  });

  it("requests the v3 tx with its function args, by 0x-prefixed lowercase txid", async () => {
    const fetchMock = stubHiro(directTx(), [ftEvent(0, PAYER, RECIPIENT, INBOX_PRICE_SATS)]);
    const r = await verifyTxidPayment(`0x${TXID.toUpperCase()}`, RECIPIENT);
    expect(r).toMatchObject({ success: true, paymentTxid: TXID });
    expect(urlOf(fetchMock.mock.calls[0])).toMatch(
      new RegExp(`/extended/v3/transactions/0x${TXID}\\?include=function_args$`)
    );
  });

  it("accepts a payment routed through a contract that forwards to sbtc-token.transfer", async () => {
    stubHiro(routedTx(), [ftEvent(0, PAYER, WRAPPER, 10), ftEvent(2, PAYER, RECIPIENT, INBOX_PRICE_SATS)]);
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: true, payerStxAddress: PAYER, paymentTxid: TXID });
  });

  it("routed: reads the events past the first page to find the payment", async () => {
    stubHiro(routedTx(), [ftEvent(0, PAYER, WRAPPER, 10), ftEvent(1, PAYER, RECIPIENT, INBOX_PRICE_SATS)], {
      pageSize: 1,
    });
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: true, payerStxAddress: PAYER, paymentTxid: TXID });
  });

  it("rewrites a cached first-page-only transaction with every event", async () => {
    const events = [ftEvent(0, PAYER, WRAPPER, 10), ftEvent(1, PAYER, RECIPIENT, INBOX_PRICE_SATS)];
    const kv = createMockKV();
    const cachedTx: StacksTx = {
      txid: `0x${TXID}`,
      status: "success",
      type: "contract_call",
      sender: PAYER,
      blockTimeIso: "2026-05-16T00:00:00.000Z",
      blockHeight: 1,
      burnBlockTime: null,
      eventCount: 2,
      contractCall: { contractId: WRAPPER, functionName: "transfer-stacks-to-stacks", args: [] },
    };
    const firstEvent: TxEvent = { index: 0, kind: "ft_transfer", assetId: `${SBTC}::sbtc-token`, sender: PAYER, recipient: WRAPPER, amount: "10" };
    await kv.put(
      `cache:tx:${TXID}`,
      JSON.stringify({ schema: "hiro-v3", tx: cachedTx, events: [firstEvent], nextCursor: "1" })
    );
    const fetchMock = stubHiro(routedTx(), events);
    const r = await verifyTxidPayment(TXID, RECIPIENT, "mainnet", undefined, kv);
    expect(r).toMatchObject({ success: true });
    // The tx itself came from the cache: only the missing events page was read.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(urlOf(fetchMock.mock.calls[0])).toContain("/events?limit=100&cursor=1");
    await flush();
    const cached = JSON.parse((await kv.get(`cache:tx:${TXID}`)) as string);
    expect(cached.events).toHaveLength(2);
  });

  it("uses a hiro-v3 cache entry without fetching the tx", async () => {
    const kv = createMockKV();
    const cachedTx: StacksTx = {
      txid: `0x${TXID}`,
      status: "success",
      type: "contract_call",
      sender: PAYER,
      blockTimeIso: "2026-05-16T00:00:00.000Z",
      blockHeight: 1,
      burnBlockTime: null,
      eventCount: 1,
      contractCall: {
        contractId: SBTC,
        functionName: "transfer",
        args: [
          { name: "amount", type: "uint", hex: hex(uintCV(INBOX_PRICE_SATS)), repr: `u${INBOX_PRICE_SATS}` },
          { name: "recipient", type: "principal", hex: hex(standardPrincipalCV(RECIPIENT)), repr: `'${RECIPIENT}` },
        ],
      },
    };
    await kv.put(`cache:tx:${TXID}`, JSON.stringify({ schema: "hiro-v3", tx: cachedTx, events: [], nextCursor: null }));
    const fetchMock = stubHiro(directTx());
    const r = await verifyTxidPayment(TXID, RECIPIENT, "mainnet", undefined, kv);
    expect(r).toMatchObject({ success: true, payerStxAddress: PAYER });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("treats an old-shape (v1) cache entry as a miss and refetches the tx", async () => {
    const kv = createMockKV();
    await kv.put(
      `cache:tx:${TXID}`,
      JSON.stringify({ tx_id: `0x${TXID}`, tx_status: "success", tx_type: "contract_call", sender_address: OTHER, events: [] })
    );
    const fetchMock = stubHiro(directTx());
    const r = await verifyTxidPayment(TXID, RECIPIENT, "mainnet", undefined, kv);
    expect(r).toMatchObject({ success: true, payerStxAddress: PAYER });
    expect(urlOf(fetchMock.mock.calls[0])).toContain(`/extended/v3/transactions/0x${TXID}?include=function_args`);
    await flush();
    expect(JSON.parse((await kv.get(`cache:tx:${TXID}`)) as string)).toMatchObject({ schema: "hiro-v3" });
  });

  it("accepts a payment at the start of a 600-event tx without reading another page", async () => {
    const fetchMock = stubHiro(routedTx(), longEvents(600, { 3: ftEvent(3, PAYER, RECIPIENT, INBOX_PRICE_SATS) }));
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: true, payerStxAddress: PAYER });
    // The tx, then the first events page.
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("accepts a payment on the first page when a later page would fail or be rate-limited", async () => {
    for (const laterPage of [
      () => new Response("{}", { status: 503 }),
      () => new Response("{}", { status: 429 }),
    ]) {
      const fetchMock = stubHiro(routedTx(), longEvents(150, { 3: ftEvent(3, PAYER, RECIPIENT, INBOX_PRICE_SATS) }), {
        laterPage,
      });
      const r = await verifyTxidPayment(TXID, RECIPIENT);
      expect(r).toMatchObject({ success: true });
      expect(fetchMock).toHaveBeenCalledTimes(2);
    }
  });

  it("does not refuse a small transfer to the recipient on page 1 while the payment is on page 2", async () => {
    const fetchMock = stubHiro(
      routedTx(),
      longEvents(150, {
        0: ftEvent(0, PAYER, RECIPIENT, 1),
        120: ftEvent(120, PAYER, RECIPIENT, INBOX_PRICE_SATS),
      })
    );
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: true });
    expect(fetchMock).toHaveBeenCalledTimes(1 + 2);
  });

  it("returns EVENTS_TRUNCATED after the first 500 events hold no payment", async () => {
    const fetchMock = stubHiro(routedTx(), longEvents(600, { 550: ftEvent(550, PAYER, RECIPIENT, INBOX_PRICE_SATS) }));
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "EVENTS_TRUNCATED" });
    expect(fetchMock).toHaveBeenCalledTimes(1 + TX_EVENT_MAX / TX_EVENT_PAGE_SIZE);
  });

  it("stops at the page request cap when Hiro serves one event per page", async () => {
    const fetchMock = stubHiro(routedTx(), longEvents(600, {}), { pageSize: 1 });
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "EVENTS_TRUNCATED" });
    expect(r).not.toHaveProperty("retryAfterSeconds");
    expect(fetchMock).toHaveBeenCalledTimes(1 + Math.ceil(TX_EVENT_MAX / TX_EVENT_PAGE_SIZE));
  });

  it("cancels the body of a page that is not ok", async () => {
    const cancel = vi.fn(async () => {});
    stubHiro(routedTx(), longEvents(150, {}), {
      laterPage: () =>
        ({ ok: false, status: 503, headers: new Headers(), body: { cancel } }) as unknown as Response,
    });
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "API_ERROR" });
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it("writes cache:tx once, with the events loaded, for a fresh routed multi-page fetch", async () => {
    const kv = createMockKV();
    const put = vi.spyOn(kv, "put");
    stubHiro(
      routedTx(),
      longEvents(150, {
        0: ftEvent(0, PAYER, WRAPPER, 10),
        120: ftEvent(120, PAYER, RECIPIENT, INBOX_PRICE_SATS),
      })
    );
    const r = await verifyTxidPayment(TXID, RECIPIENT, "mainnet", undefined, kv);
    expect(r).toMatchObject({ success: true });
    await flush();
    const writes = put.mock.calls.filter(([key]) => key === `cache:tx:${TXID}`);
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0][1] as string)).toMatchObject({ schema: "hiro-v3", nextCursor: null });
    expect(JSON.parse(writes[0][1] as string).events).toHaveLength(150);
  });

  it("writes cache:tx once for a fresh direct transfer", async () => {
    const kv = createMockKV();
    const put = vi.spyOn(kv, "put");
    stubHiro(directTx());
    await verifyTxidPayment(TXID, RECIPIENT, "mainnet", undefined, kv);
    await flush();
    expect(put.mock.calls.filter(([key]) => key === `cache:tx:${TXID}`)).toHaveLength(1);
  });

  it("returns a retryable API_ERROR when a later page is a 5xx before any payment is found", async () => {
    stubHiro(routedTx(), longEvents(150, {}), { laterPage: () => new Response("{}", { status: 503 }) });
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "API_ERROR", retryAfterSeconds: 30 });
  });

  it("does not write cache:tx when a later page fails", async () => {
    const kv = createMockKV();
    const put = vi.spyOn(kv, "put");
    stubHiro(routedTx(), longEvents(150, {}), { laterPage: () => new Response("{}", { status: 503 }) });
    const r = await verifyTxidPayment(TXID, RECIPIENT, "mainnet", undefined, kv);
    expect(r).toMatchObject({ success: false, errorCode: "API_ERROR" });
    await flush();
    expect(put.mock.calls.filter(([key]) => key === `cache:tx:${TXID}`)).toHaveLength(0);
  });

  it("returns RATE_LIMITED with Hiro's Retry-After when a later page is rate-limited before any payment", async () => {
    stubHiro(routedTx(), longEvents(150, {}), {
      laterPage: () => new Response("{}", { status: 429, headers: { "Retry-After": "7" } }),
    });
    // stacksApiFetch retries a 429 after Retry-After; skip the waits.
    vi.useFakeTimers();
    try {
      const pending = verifyTxidPayment(TXID, RECIPIENT);
      await vi.runAllTimersAsync();
      const r = await pending;
      expect(r).toMatchObject({ success: false, errorCode: "RATE_LIMITED", retryAfterSeconds: 7 });
    } finally {
      vi.useRealTimers();
    }
  });

  // Hiro gives a mint no sender, so this event shape does not occur; the test
  // pins the explicit `ft_asset.type` check.
  it("routed: ignores an sBTC FT event that is not a transfer", async () => {
    const mint = ftEvent(0, PAYER, RECIPIENT, INBOX_PRICE_SATS);
    (mint.ft_asset as { type: string }).type = "mint";
    stubHiro(routedTx(), [mint]);
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "NOT_SBTC_TRANSFER" });
  });

  it("routed: returns NOT_SBTC_TRANSFER when the sender moved no sBTC", async () => {
    stubHiro(routedTx(), [ftEvent(0, WRAPPER, RECIPIENT, INBOX_PRICE_SATS)]);
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "NOT_SBTC_TRANSFER" });
  });

  it("routed: returns RECIPIENT_MISMATCH when the sBTC went to someone else", async () => {
    stubHiro(routedTx(), [ftEvent(0, PAYER, OTHER, INBOX_PRICE_SATS)]);
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "RECIPIENT_MISMATCH" });
  });

  it("routed: returns INSUFFICIENT_AMOUNT when the transfer to the recipient is below the price", async () => {
    stubHiro(routedTx(), [ftEvent(0, PAYER, WRAPPER, 1000), ftEvent(2, PAYER, RECIPIENT, INBOX_PRICE_SATS - 1)]);
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "INSUFFICIENT_AMOUNT" });
  });

  it("routed: an FT transfer event missing a field is a final EVENTS_TRUNCATED, never skipped", async () => {
    const broken = ftEvent(0, PAYER, RECIPIENT, INBOX_PRICE_SATS);
    delete (broken.ft_asset as { recipient?: string }).recipient;
    stubHiro(routedTx(), [broken]);
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "EVENTS_TRUNCATED" });
    expect(r).not.toHaveProperty("retryAfterSeconds");
  });

  it("routed: a print event missing value.hex is a final EVENTS_TRUNCATED", async () => {
    stubHiro(routedTx(), [{ event_index: 0, type: "contract_log", contract_log: { contract_id: SBTC, topic: "print" } }]);
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "EVENTS_TRUNCATED" });
  });
});

describe("verifyTxidPayment: which Hiro answers are final (#1146)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  // A 400 / 404 on a later page: the tx was found, so Hiro's events index is
  // behind (a gap, bounded below). Other statuses are about the path to Hiro.
  it.each([400, 401, 403, 404, 408, 422])("keeps a later page %i retryable (API_ERROR)", async (status) => {
    stubHiro(routedTx(), longEvents(150, {}), { laterPage: () => new Response("{}", { status }) });
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "API_ERROR", retryAfterSeconds: 30 });
  });

  it("keeps an empty later page retryable (API_ERROR)", async () => {
    stubHiro(routedTx(), longEvents(150, {}), {
      laterPage: () => json({ total: 150, limit: 100, cursor: { next: null }, results: [] }),
    });
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "API_ERROR", retryAfterSeconds: 30 });
  });

  it("keeps a first events page 400 retryable: a just-confirmed tx Hiro has not indexed events for", async () => {
    vi.stubGlobal(
      "fetch",
      fakeHiro({
        tx: routedTx(),
        events: longEvents(10, {}),
        eventsPage: () => json({ statusCode: 400, error: "Bad Request", message: "Transaction not found" }, 400),
      })
    );
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "API_ERROR", retryAfterSeconds: 30 });
  });

  it.each([401, 403, 408])("keeps a %i on the txid retryable (API_ERROR)", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status })));
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "API_ERROR", retryAfterSeconds: 30 });
  });

  it.each([400, 422])("answers a %i on the txid as a final API_ERROR (no Retry-After)", async (status) => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status })));
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "API_ERROR" });
    expect(r).not.toHaveProperty("retryAfterSeconds");
  });

  it("answers a 404 on the txid as TXID_NOT_FOUND", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => json({ statusCode: 404, message: "Transaction not found" }, 404)));
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "TXID_NOT_FOUND" });
  });

  it("answers a tx response missing a field with a retryable API_ERROR naming it", async () => {
    const tx = routedTx();
    delete tx.sender;
    stubHiro(tx);
    const r = await verifyTxidPayment(TXID, RECIPIENT);
    expect(r).toMatchObject({ success: false, errorCode: "API_ERROR", retryAfterSeconds: 30 });
    expect(r.error).toContain("sender.address");
  });
});

describe("verifyTxidPayment: a gap that never heals still ends (#1146 follow-up)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  const verifyAt = async (status: number, kv: KVNamespace, at: string) => {
    vi.setSystemTime(new Date(at));
    stubHiro(routedTx(), longEvents(150, {}), {
      laterPage: () =>
        status === 200
          ? json({ total: 150, limit: 100, cursor: { next: null }, results: [] })
          : new Response("{}", { status }),
    });
    return verifyTxidPayment(TXID, RECIPIENT, "mainnet", undefined, kv);
  };

  it.each([200, 400, 404, 422])(
    "keeps a gap (later page %i) retryable for 15 minutes, then returns EVENTS_TRUNCATED",
    async (status) => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const kv = createMockKV();
      expect(await verifyAt(status, kv, "2026-05-16T00:00:00Z")).toMatchObject({ errorCode: "API_ERROR", retryAfterSeconds: 30 });
      expect(await verifyAt(status, kv, "2026-05-16T00:14:30Z")).toMatchObject({ errorCode: "API_ERROR" });
      const r = await verifyAt(status, kv, "2026-05-16T00:15:00Z");
      expect(r).toMatchObject({ success: false, errorCode: "EVENTS_TRUNCATED" });
      expect(r).not.toHaveProperty("retryAfterSeconds");
    }
  );

  it.each([403, 503])("never turns a later-page %i final", async (status) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const kv = createMockKV();
    expect(await verifyAt(status, kv, "2026-05-16T00:00:00Z")).toMatchObject({ errorCode: "API_ERROR" });
    expect(await verifyAt(status, kv, "2026-05-17T00:00:00Z")).toMatchObject({ errorCode: "API_ERROR", retryAfterSeconds: 30 });
  });
});
