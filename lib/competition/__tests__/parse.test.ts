/**
 * Tests for lib/competition/parse.ts
 *
 * Phase 3.1 PR-B — fixtures for each Bitflow protocol shape.
 *
 * Approach: rather than hard-code a full Hiro response per protocol
 * (huge JSON blobs that decay quickly), each fixture exercises a specific
 * event-graph shape: simple two-leg swap, multi-hop xyk-helper, dlmm
 * router, provider-attribution path. The parser is event-graph driven so
 * these fixtures stay representative even if individual contracts evolve.
 */

import { describe, it, expect } from "vitest";
import { parseSwapFromTx, STX_ASSET_ID, type SwapTxInput } from "../parse";
import type { TxEvent } from "@/lib/hiro/tx-events";
import {
  AIBTC_PROVIDER_ADDRESS,
  PROVIDER_ATTRIBUTION_CONTRACTS,
} from "../allowlist";

const AGENT = "SP4DXVEC16FS6QR7RBKGWZYJKTXPC81W49W0ATJE";
const POOL = "SPQC38PW542EQJ5M11CR25P7BS1CA6QT4TBXGB3M";
const WSTX = "SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.wstx::wstx";
const STSTX = "SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.ststx-token::ststx";

let nextIndex = 0;
const stx = (sender: string, recipient: string, amount: string): TxEvent => ({
  index: nextIndex++,
  kind: "stx_transfer",
  sender,
  recipient,
  amount,
});
const ft = (sender: string, recipient: string, amount: string, assetId: string): TxEvent => ({
  index: nextIndex++,
  kind: "ft_transfer",
  assetId,
  sender,
  recipient,
  amount,
});

function baseTx(overrides: Partial<SwapTxInput> = {}): SwapTxInput {
  return {
    sender: AGENT,
    contractCall: {
      contractId: `${POOL}.stableswap-stx-ststx-v-1-2`,
      functionName: "swap-x-for-y",
      args: [],
    },
    events: [],
    ...overrides,
  };
}

describe("parseSwapFromTx — stableswap (simple two-leg)", () => {
  it("parses an outbound STX + inbound stSTX into a single SwapRow", () => {
    const tx = baseTx({
      events: [
        stx(AGENT, POOL, "1000000"),
        ft(POOL, AGENT, "859839", STSTX),
      ],
    });

    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.swap.token_in).toBe(STX_ASSET_ID);
    expect(result.swap.amount_in).toBe(1000000);
    expect(result.swap.token_out).toBe(STSTX);
    expect(result.swap.amount_out).toBe(859839);
    expect(result.swap.function_name).toBe("swap-x-for-y");
  });

  it("handles the reverse direction (ft out, stx in)", () => {
    const tx = baseTx({
      contractCall: {
        contractId: `${POOL}.stableswap-stx-ststx-v-1-2`,
        functionName: "swap-y-for-x",
        args: [],
      },
      events: [
        ft(AGENT, POOL, "500000", STSTX),
        stx(POOL, AGENT, "580000"),
      ],
    });

    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.swap.token_in).toBe(STSTX);
    expect(result.swap.amount_in).toBe(500000);
    expect(result.swap.token_out).toBe(STX_ASSET_ID);
    expect(result.swap.amount_out).toBe(580000);
  });
});

describe("parseSwapFromTx — xyk multi-hop", () => {
  it("collapses an N-hop route to the largest outbound + largest inbound", () => {
    // Simulates xyk-swap-helper-c (swap through intermediate token).
    const ALEX = "SP3K8BC0PPEVCV7NZ6QSRWPQ2JE9E5B6N3PA0KBR9.alex-token::alex";
    const tx = baseTx({
      contractCall: {
        contractId: "SM1793C4R5PZ4NS4VQ4WMP7SKKYVH8JZEWSZ9HCCR.xyk-swap-helper-v-1-3",
        functionName: "swap-helper-c",
        args: [],
      },
      events: [
        // Agent sends STX to hop1
        stx(AGENT, POOL, "1000000"),
        // Intermediate hop ALEX → agent (small amount, should NOT be picked)
        ft(POOL, AGENT, "1", ALEX),
        // Agent sends ALEX onward (smaller — should NOT outrank initial STX leg)
        ft(AGENT, POOL, "1", ALEX),
        // Final receive: stSTX, large
        ft(POOL, AGENT, "859839", STSTX),
      ],
    });

    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.swap.amount_in).toBe(1000000);
    expect(result.swap.token_in).toBe(STX_ASSET_ID);
    expect(result.swap.amount_out).toBe(859839);
    expect(result.swap.token_out).toBe(STSTX);
  });
});

describe("parseSwapFromTx — PR-E provider attribution", () => {
  it("extracts the `provider` clarity arg when the contract is in PROVIDER_ATTRIBUTION_CONTRACTS", () => {
    expect(PROVIDER_ATTRIBUTION_CONTRACTS.has(
      "SM1793C4R5PZ4NS4VQ4WMP7SKKYVH8JZEWSZ9HCCR.xyk-swap-helper-v-1-3"
    )).toBe(true);

    const tx = baseTx({
      contractCall: {
        contractId: "SM1793C4R5PZ4NS4VQ4WMP7SKKYVH8JZEWSZ9HCCR.xyk-swap-helper-v-1-3",
        functionName: "swap-helper-a",
        args: [
          { name: "provider", repr: `'${AIBTC_PROVIDER_ADDRESS}` },
          { name: "amount-in", repr: "u1000000" },
        ],
      },
      events: [
        stx(AGENT, POOL, "1000000"),
        ft(POOL, AGENT, "859839", STSTX),
      ],
    });

    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const audit = JSON.parse(result.swap.raw_event_json) as { provider?: string };
    expect(audit.provider).toBe(AIBTC_PROVIDER_ADDRESS);
  });

  it("does not include provider for contracts not in PROVIDER_ATTRIBUTION_CONTRACTS", () => {
    const tx = baseTx({
      contractCall: {
        contractId: `${POOL}.stableswap-stx-ststx-v-1-2`,
        functionName: "swap-x-for-y",
        args: [
          { name: "provider", repr: `'${AIBTC_PROVIDER_ADDRESS}` },
        ],
      },
      events: [
        stx(AGENT, POOL, "1000000"),
        ft(POOL, AGENT, "859839", STSTX),
      ],
    });
    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const audit = JSON.parse(result.swap.raw_event_json) as Record<string, unknown>;
    expect(audit.provider).toBeUndefined();
  });
});

describe("parseSwapFromTx — rejection paths", () => {
  it("rejects tx with no transfer events with no_transfer_events", () => {
    const tx = baseTx({ events: [] });
    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("no_transfer_events");
  });

  it("rejects tx with only outbound transfers (incomplete swap) with incomplete_events", () => {
    const tx = baseTx({
      events: [
        stx(AGENT, POOL, "1000000"),
      ],
    });
    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("incomplete_events");
  });

  it("rejects non-integer / negative / NaN amount with invalid_amount", () => {
    const tx = baseTx({
      events: [
        stx(AGENT, POOL, "not-a-number"),
      ],
    });
    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.code).toBe("invalid_amount");
  });
});

describe("parseSwapFromTx: event kinds", () => {
  it("reads only transfers: mints, burns, prints and other events are not legs", () => {
    const tx = baseTx({
      events: [
        { index: 0, kind: "other" },
        { index: 1, kind: "print", contractId: `${POOL}.stableswap-stx-ststx-v-1-2`, hex: "0x00" },
        stx(AGENT, POOL, "1000000"),
        ft(POOL, AGENT, "859839", STSTX),
        { index: 9, kind: "other" },
      ],
    });
    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.swap.token_in).toBe(STX_ASSET_ID);
    expect(result.swap.token_out).toBe(STSTX);
    const audit = JSON.parse(result.swap.raw_event_json) as { legsOut: unknown[]; legsIn: unknown[] };
    expect(audit.legsOut).toHaveLength(1);
    expect(audit.legsIn).toHaveLength(1);
  });

  it("ignores transfers that do not touch the agent, or go from the agent to itself", () => {
    const tx = baseTx({
      events: [
        stx(POOL, WSTX.split("::")[0], "5000000"),
        stx(AGENT, AGENT, "7000000"),
        stx(AGENT, POOL, "1000000"),
        ft(POOL, AGENT, "859839", STSTX),
      ],
    });
    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.swap.amount_in).toBe(1000000);
  });
});

describe("parseSwapFromTx: audit blob is unchanged from the v1 parser", () => {
  it("serializes legs in the same field order and shape", () => {
    const tx = baseTx({ events: [stx(AGENT, POOL, "1000000"), ft(POOL, AGENT, "859839", STSTX)] });
    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.swap.raw_event_json).toBe(
      JSON.stringify({
        legsOut: [{ asset_id: "stx", amount: 1000000, counterparty: POOL }],
        legsIn: [{ asset_id: STSTX, amount: 859839, counterparty: POOL }],
      })
    );
  });
});

describe("parseSwapFromTx — audit blob shape", () => {
  it("records both legs in raw_event_json so a reviewer can trace amounts back to events", () => {
    const tx = baseTx({
      events: [
        stx(AGENT, POOL, "1000000"),
        ft(POOL, AGENT, "859839", STSTX),
      ],
    });
    const result = parseSwapFromTx(tx);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const audit = JSON.parse(result.swap.raw_event_json) as { legsOut: unknown[]; legsIn: unknown[] };
    expect(audit.legsOut).toHaveLength(1);
    expect(audit.legsIn).toHaveLength(1);
  });
});
