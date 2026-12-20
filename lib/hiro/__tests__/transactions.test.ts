import { describe, expect, it } from "vitest";
import { fetchStacksTx, normalizeTxid, parseStacksTx, type HiroClient } from "../transactions";
import { fakeHiro, json, v3Tx } from "./fake-hiro";

const API = "https://api.hiro.so";
const client = (fetchFn: (url: string) => Promise<Response>): HiroClient => ({ apiBase: API, fetch: fetchFn });

describe("normalizeTxid", () => {
  it("adds 0x and lowercases, so Hiro does not redirect", () => {
    expect(normalizeTxid("ABCD")).toBe("0xabcd");
    expect(normalizeTxid("0xAbCd")).toBe("0xabcd");
    expect(normalizeTxid(" 0XABCD ")).toBe("0xabcd");
  });
});

describe("fetchStacksTx", () => {
  it("asks v3 for the tx with its function args", async () => {
    const fetchFn = fakeHiro({ tx: v3Tx() });
    await fetchStacksTx(client(fetchFn), "ABC123");
    expect(fetchFn).toHaveBeenCalledWith(`${API}/extended/v3/transactions/0xabc123?include=function_args`);
  });

  it("reads a confirmed contract call", async () => {
    const r = await fetchStacksTx(
      client(fakeHiro({
        tx: v3Tx({
          tx_id: "0xabc",
          sender: "SPSENDER",
          function_args: [{ name: "amount", type: "uint", hex: "0x01", repr: "u5" }],
        }),
        events: [{ event_index: 0, type: "stx_asset", stx_asset: { type: "lock" } }],
      })),
      "0xabc"
    );
    expect(r).toEqual({
      ok: true,
      value: {
        txid: "0xabc",
        status: "success",
        type: "contract_call",
        sender: "SPSENDER",
        blockTimeIso: "2026-05-16T00:00:00.000Z",
        blockHeight: 1,
        burnBlockTime: Date.parse("2026-05-16T00:00:00.000Z") / 1000,
        eventCount: 1,
        contractCall: {
          contractId: expect.stringContaining("sbtc-token"),
          functionName: "transfer",
          args: [{ name: "amount", type: "uint", hex: "0x01", repr: "u5" }],
        },
      },
    });
  });

  it("reads a pending tx, which has no block and no event_count", async () => {
    const body = v3Tx({ status: "pending" });
    delete (body as Record<string, unknown>).event_count;
    const r = parseStacksTx(body);
    expect(r).toMatchObject({ ok: true, value: { status: "pending", blockTimeIso: null, eventCount: 0 } });
  });

  it.each([
    [404, { kind: "not_found" }],
    [400, { kind: "rejected", status: 400 }],
    [422, { kind: "rejected", status: 422 }],
    [503, { kind: "unavailable", detail: "Hiro returned HTTP 503" }],
    [410, { kind: "unavailable", detail: "Hiro returned HTTP 410" }],
  ])("classifies HTTP %i", async (status, failure) => {
    const r = await fetchStacksTx(client(async () => json({}, status)), "0xabc");
    expect(r).toEqual({ ok: false, failure });
  });

  it("classifies a 429 as rate limited with Hiro's Retry-After", async () => {
    const r = await fetchStacksTx(client(async () => json({}, 429, { "Retry-After": "7" })), "0xabc");
    expect(r).toEqual({ ok: false, failure: { kind: "rate_limited", retryAfterSeconds: 7 } });
  });

  it("reports a network error as unavailable", async () => {
    const r = await fetchStacksTx(client(async () => { throw new Error("boom"); }), "0xabc");
    expect(r).toMatchObject({ ok: false, failure: { kind: "unavailable" } });
  });

  it("reports a body that is not JSON as unavailable", async () => {
    const r = await fetchStacksTx(client(async () => new Response("<html>")), "0xabc");
    expect(r).toMatchObject({ ok: false, failure: { kind: "unavailable" } });
  });
});

describe("parseStacksTx names the field Hiro left out instead of guessing", () => {
  const without = (path: string) => {
    const body = { event_count: 1, ...v3Tx() } as Record<string, unknown>;
    const [a, b] = path.split(".");
    if (b) delete (body[a] as Record<string, unknown>)[b];
    else delete body[a];
    return body;
  };

  it.each([
    ["tx_id", "tx_id"],
    ["status", "status"],
    ["type", "type"],
    ["sender", "sender.address"],
    ["event_count", "event_count"],
    ["contract_call", "contract_call"],
    ["contract_call.function_args", "contract_call.function_args"],
  ])("missing %s", (path, field) => {
    const r = parseStacksTx(without(path));
    expect(r).toEqual({
      ok: false,
      failure: { kind: "unavailable", detail: `Hiro's transaction response has no ${field}` },
    });
  });

  it("a confirmed tx with no block time", () => {
    const body = { event_count: 1, ...v3Tx() } as Record<string, unknown>;
    delete body.block;
    delete body.bitcoin_block;
    expect(parseStacksTx(body)).toMatchObject({ ok: false, failure: { detail: expect.stringContaining("block.time_iso") } });
  });

  it("does not stand in the Bitcoin block time for a missing Stacks block time", () => {
    const body = { event_count: 1, ...v3Tx(), block: { height: 1 } };
    expect(parseStacksTx(body)).toMatchObject({ ok: false, failure: { detail: expect.stringContaining("block.time_iso") } });
  });

  it.each(["dropped_replace_by_fee", "abort_by_response"])(
    "reads a %s tx with no block or event_count, so it is refused on its status",
    (status) => {
      const body = v3Tx({ status, block_time_iso: null }) as Record<string, unknown>;
      expect(parseStacksTx(body)).toMatchObject({ ok: true, value: { status, blockTimeIso: null, eventCount: 0 } });
    }
  );

  it("a token transfer has no contract call", () => {
    expect(parseStacksTx({ event_count: 0, ...v3Tx({ type: "token_transfer" }) })).toMatchObject({
      ok: true,
      value: { type: "token_transfer", contractCall: null },
    });
  });

  it("extracts token_transfer recipient, amount, and memo when present", () => {
    const body = {
      event_count: 1,
      ...v3Tx({ type: "token_transfer" }),
      token_transfer: {
        recipient: "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7",
        amount: "1100000",
        memo: { hex: "0x5357524d3a73775f616263", repr: "SWRM:sw_abc" },
      },
    };
    expect(parseStacksTx(body)).toMatchObject({
      ok: true,
      value: {
        type: "token_transfer",
        contractCall: null,
        tokenTransfer: {
          recipient: "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7",
          amount: "1100000",
          memoHex: "0x5357524d3a73775f616263",
          memoRepr: "SWRM:sw_abc",
        },
      },
    });
  });
});
