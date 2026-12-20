import { describe, expect, it } from "vitest";
import { SBTC_CONTRACT, checkFunding, checkPayout, decodeMemoRepr, type HiroTx } from "../fund";

const PAY_TO = "SP000000000000000000002Q6VF78";
const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");

function tx(over: Partial<{ amount: string; recipient: string; memo: string; status: string; contract: string }> = {}): HiroTx {
  return {
    tx_id: "0x" + "ab".repeat(32),
    tx_status: over.status ?? "success",
    tx_type: "contract_call",
    canonical: true,
    sender_address: "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9",
    contract_call: {
      contract_id: over.contract ?? SBTC_CONTRACT,
      function_name: "transfer",
      function_args: [
        { name: "amount", repr: over.amount ?? "u5500" },
        { name: "sender", repr: "'SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9" },
        { name: "recipient", repr: `'${over.recipient ?? PAY_TO}` },
        { name: "memo", repr: over.memo ?? `(some 0x${hex("SWRM:sw_abcd2345")})` },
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
});

describe("checkPayout", () => {
  const AGENT = "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9";
  const payout = (amount = "u1000", recipient = AGENT, sender = PAY_TO, memo = `(some 0x${hex("SWRM:sw_abcd2345")})`): HiroTx => ({
    tx_status: "success",
    tx_type: "contract_call",
    canonical: true,
    contract_call: {
      contract_id: SBTC_CONTRACT,
      function_name: "transfer",
      function_args: [
        { name: "amount", repr: amount },
        { name: "sender", repr: `'${sender}` },
        { name: "recipient", repr: `'${recipient}` },
        { name: "memo", repr: memo },
      ],
    },
  });
  const want = { payFrom: PAY_TO, recipient: AGENT, amountSats: 1000, campaignId: "sw_abcd2345" };
  it("accepts the exact transfer", () => expect(checkPayout(payout(), want)).toBeNull());
  it("refuses wrong amount, recipient, sender and memo", () => {
    expect(checkPayout(payout("u999"), want)).toMatch(/amount/);
    expect(checkPayout(payout("u1000", PAY_TO), want)).toMatch(/different address/);
    expect(checkPayout(payout("u1000", AGENT, AGENT), want)).toMatch(/payout address/);
    expect(checkPayout(payout("u1000", AGENT, PAY_TO, "none"), want)).toMatch(/memo/);
  });
});
