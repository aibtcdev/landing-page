import { describe, expect, it } from "vitest";
import type { StacksTx } from "@/lib/hiro/transactions";
import { SBTC_CONTRACT, USDCX_CONTRACT, checkFunding, checkPayout, decodeMemoRepr, hiroErrorToHttp } from "../fund";

const PAY_TO = "SP000000000000000000002Q6VF78";
const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");

function tx(over: Partial<{ amount: string; recipient: string; memo: string; status: string; contract: string }> = {}): StacksTx {
  return {
    txid: "0x" + "ab".repeat(32),
    status: over.status ?? "success",
    type: "contract_call",
    sender: "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9",
    blockTimeIso: "2026-12-17T00:00:00.000Z",
    blockHeight: 100,
    burnBlockTime: 1797465600,
    eventCount: 1,
    contractCall: {
      contractId: over.contract ?? SBTC_CONTRACT,
      functionName: "transfer",
      args: [
        { name: "amount", type: "uint", hex: "0x01", repr: over.amount ?? "u5500" },
        { name: "sender", type: "principal", hex: "0x05", repr: "'SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9" },
        { name: "recipient", type: "principal", hex: "0x05", repr: `'${over.recipient ?? PAY_TO}` },
        { name: "memo", type: "(optional (buff 34))", hex: "0x0a", repr: over.memo ?? `(some 0x${hex("SWRM:sw_abcd2345")})` },
      ],
    },
  };
}

describe("decodeMemoRepr", () => {
  it("decodes some-buffers and rejects none", () => {
    expect(decodeMemoRepr(`(some 0x${hex("SWRM:sw_x")})`)).toBe("SWRM:sw_x");
    expect(decodeMemoRepr("none")).toBeNull();
    expect(decodeMemoRepr("(some 0xff)")).toBeNull();
  });
});

describe("checkFunding", () => {
  it("accepts an exact or larger sBTC transfer with the memo", () => {
    const r = checkFunding(tx(), "sw_abcd2345", 5500, PAY_TO);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.funding.amount).toBe(BigInt(5500));
    expect(checkFunding(tx({ amount: "u9000" }), "sw_abcd2345", 5500, PAY_TO).ok).toBe(true);
  });
  it("refuses short, misdirected, wrong-memo, failed, pending and non-sBTC transfers", () => {
    expect(checkFunding(tx({ amount: "u5499" }), "sw_abcd2345", 5500, PAY_TO)).toMatchObject({ ok: false, status: 422 });
    expect(checkFunding(tx({ recipient: "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9" }), "sw_abcd2345", 5500, PAY_TO)).toMatchObject({ ok: false });
    expect(checkFunding(tx({ memo: `(some 0x${hex("SWRM:sw_other")})` }), "sw_abcd2345", 5500, PAY_TO)).toMatchObject({ ok: false });
    expect(checkFunding(tx({ memo: "none" }), "sw_abcd2345", 5500, PAY_TO)).toMatchObject({ ok: false });
    expect(checkFunding(tx({ status: "abort_by_response" }), "sw_abcd2345", 5500, PAY_TO)).toMatchObject({ ok: false, status: 422 });
    expect(checkFunding(tx({ status: "pending" }), "sw_abcd2345", 5500, PAY_TO)).toMatchObject({ ok: false, status: 409 });
    expect(checkFunding(tx({ contract: "SP000.fake-sbtc" }), "sw_abcd2345", 5500, PAY_TO)).toMatchObject({ ok: false });
  });

  it("verifies native STX transfers and USDCx SIP-010 transfers", () => {
    const stxTx: StacksTx = {
      txid: "0x" + "ef".repeat(32),
      status: "success",
      type: "token_transfer",
      sender: "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9",
      blockTimeIso: "2026-12-17T00:00:00.000Z",
      blockHeight: 100,
      burnBlockTime: 1797465600,
      eventCount: 1,
      contractCall: null,
      tokenTransfer: {
        recipient: PAY_TO,
        amount: "11000000",
        memoHex: `0x${hex("SWRM:sw_abcd2345")}`,
        memoRepr: "SWRM:sw_abcd2345",
      },
    };
    const stxOk = checkFunding(stxTx, "sw_abcd2345", 11_000_000, PAY_TO, "stx");
    expect(stxOk).toMatchObject({ ok: true, funding: { asset: "stx", amount: BigInt(11_000_000) } });
    expect(checkFunding(tx(), "sw_abcd2345", 5500, PAY_TO, "stx")).toMatchObject({ ok: false, status: 422 });

    const usdcxOk = checkFunding(tx({ contract: USDCX_CONTRACT, amount: "u22000000" }), "sw_abcd2345", 22_000_000, PAY_TO, "usdcx");
    expect(usdcxOk).toMatchObject({ ok: true, funding: { asset: "usdcx", amount: BigInt(22_000_000) } });
  });
});

describe("checkPayout", () => {
  const AGENT = "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9";
  const payout = (amount = "u1000", recipient = AGENT, sender = PAY_TO, memo = `(some 0x${hex("SWRM:sw_abcd2345")})`): StacksTx => ({
    txid: "0x" + "cd".repeat(32),
    status: "success",
    type: "contract_call",
    sender,
    blockTimeIso: "2026-12-17T00:00:00.000Z",
    blockHeight: 100,
    burnBlockTime: 1797465600,
    eventCount: 1,
    contractCall: {
      contractId: SBTC_CONTRACT,
      functionName: "transfer",
      args: [
        { name: "amount", type: "uint", hex: "0x01", repr: amount },
        { name: "sender", type: "principal", hex: "0x05", repr: `'${sender}` },
        { name: "recipient", type: "principal", hex: "0x05", repr: `'${recipient}` },
        { name: "memo", type: "(optional (buff 34))", hex: "0x0a", repr: memo },
      ],
    },
  });
  const want = { payFrom: PAY_TO, recipient: AGENT, amountSats: 1000, campaignId: "sw_abcd2345" };
  it("accepts the exact transfer", () => expect(checkPayout(payout(), want)).toBeNull());
  it("refuses wrong amount, recipient, sender and memo", () => {
    expect(checkPayout(payout("u999"), want)).toMatch(/amount/);
    expect(checkPayout(payout("u1000", PAY_TO), want)).toMatch(/different address/);
    expect(checkPayout(payout("u1000", AGENT, AGENT), want)).toMatch(/payout address/);
    expect(
      checkPayout(payout("u1000", AGENT, AGENT), {
        ...want,
        payFromError: `Only the creator wallet (${PAY_TO}) can pay submissions for this swarm.`,
      })
    ).toBe(`Only the creator wallet (${PAY_TO}) can pay submissions for this swarm.`);
    expect(checkPayout(payout("u1000", AGENT, PAY_TO, "none"), want)).toMatch(/memo/);
  });
});

describe("hiroErrorToHttp", () => {
  it("maps Hiro v3 failures to Swarm HTTP statuses", () => {
    expect(hiroErrorToHttp({ kind: "not_found" }).status).toBe(404);
    expect(hiroErrorToHttp({ kind: "rejected", status: 400 }).status).toBe(400);
    expect(hiroErrorToHttp({ kind: "rate_limited", retryAfterSeconds: 5 }).status).toBe(503);
    expect(hiroErrorToHttp({ kind: "unavailable", detail: "timeout" }).status).toBe(503);
  });
});
