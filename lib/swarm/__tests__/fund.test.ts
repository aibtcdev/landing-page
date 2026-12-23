import { describe, expect, it } from "vitest";
import type { StacksTx } from "@/lib/hiro/transactions";
import { SBTC_CONTRACT, checkPayout, decodeMemoRepr, hiroErrorToHttp } from "../fund";

const PAY_TO = "SP000000000000000000002Q6VF78";
const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");

describe("decodeMemoRepr", () => {
  it("decodes Clarity (some 0x...) memos and rejects others", () => {
    expect(decodeMemoRepr(`(some 0x${hex("SWRM:sw_abcd2345")})`)).toBe("SWRM:sw_abcd2345");
    expect(decodeMemoRepr("none")).toBeNull();
    expect(decodeMemoRepr(undefined)).toBeNull();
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
  it("refuses SIP-010 transfers if either tx.sender or args.sender mismatches payFrom", () => {
    const mismatchTxSender: StacksTx = { ...payout(), sender: AGENT };
    expect(checkPayout(mismatchTxSender, want)).toMatch(/payout address/);

    const base = payout();
    const mismatchArgSender: StacksTx = {
      ...base,
      sender: PAY_TO,
      contractCall: {
        ...base.contractCall!,
        args: base.contractCall!.args.map((a) => (a.name === "sender" ? { ...a, repr: `'${AGENT}` } : a)),
      },
    };
    expect(checkPayout(mismatchArgSender, want)).toMatch(/payout address/);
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
