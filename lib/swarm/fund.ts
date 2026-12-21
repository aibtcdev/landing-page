/**
 * AIBTC Swarm: reads a Stacks transaction (Hiro v3 `StacksTx`) and decides
 * whether it funds or pays out a campaign in sBTC, STX, or USDCx.
 * Pure; routes fetch the transaction via `lib/hiro/transactions.ts`.
 */
import type { HiroFailure, StacksTx } from "@/lib/hiro/transactions";
import { paymentMemo } from "./catalog";
import { formatAssetAmount } from "./pricing";
import type { SwarmAsset } from "./types";

export const SBTC_CONTRACT = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
export const USDCX_CONTRACT = "SP120SBRBQJ00MCWS7TM5R8WJNTTKD5K0HFRC2CNE.usdcx";

export interface Funding {
  txid: string;
  asset: SwarmAsset;
  amount: bigint;
  sender: string;
}

export type FundCheck = { ok: true; funding: Funding } | { ok: false; status: number; error: string };

export const TXID = /^(0x)?[0-9a-fA-F]{64}$/;

export function normaliseTxid(txid: string): string {
  return (txid.startsWith("0x") ? txid : `0x${txid}`).toLowerCase();
}

/** Maps a Hiro v3 failure to the HTTP status and message Swarm routes return. */
export function hiroErrorToHttp(failure: HiroFailure): { status: number; error: string } {
  switch (failure.kind) {
    case "not_found":
      return { status: 404, error: "Transaction not found yet. If you just sent it, wait a minute and try again." };
    case "rejected":
      return { status: 400, error: "txid was rejected by the Stacks API." };
    case "rate_limited":
      return { status: 503, error: "The Stacks API is busy right now. Try again shortly." };
    case "unavailable":
      return { status: 503, error: "Could not reach the Stacks API right now. Try again shortly." };
  }
}

/** Decodes a raw hex string (`0x...`) as UTF-8, stripping trailing NUL bytes. */
export function decodeHexMemo(hexStr: string | null | undefined): string | null {
  if (!hexStr) return null;
  const clean = hexStr.startsWith("0x") ? hexStr.slice(2) : hexStr;
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2) return null;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\0+$/, "");
  } catch {
    return null;
  }
}

/** "(some 0x5357...)" -> decoded UTF-8 text, else null. */
export function decodeMemoRepr(repr: string | undefined): string | null {
  const m = repr?.match(/^\(some 0x([0-9a-fA-F]*)\)$/);
  if (!m) return null;
  return decodeHexMemo(m[1]);
}

function stxTransferMemo(tx: StacksTx): string | null {
  const tt = tx.tokenTransfer;
  if (!tt) return null;
  if (tt.memoHex) return decodeHexMemo(tt.memoHex);
  return tt.memoRepr ? tt.memoRepr.replace(/\0+$/, "") : null;
}

/**
 * The transaction funds the campaign when it is a confirmed transfer of `asset`
 * (`sbtc`, `stx`, or `usdcx`) to `payTo` of at least `totalUnits`, carrying memo SWRM:{campaignId}.
 */
export function checkFunding(
  tx: StacksTx,
  campaignId: string,
  totalUnits: number,
  payTo: string,
  asset: SwarmAsset = "sbtc"
): FundCheck {
  if (tx.status === "pending") return { ok: false, status: 409, error: "The transaction is still pending. Try again after it confirms." };
  if (tx.status !== "success") return { ok: false, status: 422, error: `The transaction did not succeed (status ${tx.status}).` };

  const want = paymentMemo(campaignId);

  if (asset === "stx") {
    const tt = tx.tokenTransfer;
    if (tx.type !== "token_transfer" || !tt) {
      return { ok: false, status: 422, error: "This is not an STX transfer." };
    }
    if (tt.recipient !== payTo) {
      return { ok: false, status: 422, error: `The transfer was not sent to the campaign address ${payTo}.` };
    }
    const memo = stxTransferMemo(tx);
    if (memo !== want) {
      return { ok: false, status: 422, error: `The transfer memo must be exactly ${want}${memo ? ` (found ${memo})` : " (none found)"}.` };
    }
    if (!/^\d+$/.test(tt.amount)) return { ok: false, status: 422, error: "Could not read the transfer amount." };
    const amount = BigInt(tt.amount);
    if (amount < BigInt(totalUnits)) {
      return {
        ok: false,
        status: 422,
        error: `The transfer is ${formatAssetAmount(Number(amount), "stx")}; this campaign needs ${formatAssetAmount(totalUnits, "stx")}. Partial payments are not supported, so this transfer cannot fund it.`,
      };
    }
    return {
      ok: true,
      funding: { txid: normaliseTxid(tx.txid), asset: "stx", amount, sender: tx.sender },
    };
  }

  const expectedContract = asset === "sbtc" ? SBTC_CONTRACT : USDCX_CONTRACT;
  const assetLabel = asset === "sbtc" ? "sBTC" : "USDCx";
  const call = tx.contractCall;
  if (tx.type !== "contract_call" || call?.contractId !== expectedContract || call.functionName !== "transfer") {
    return { ok: false, status: 422, error: `This is not a ${assetLabel} transfer.` };
  }
  const arg = (name: string) => call.args.find((a) => a.name === name)?.repr;
  const recipient = arg("recipient")?.replace(/^'/, "");
  if (recipient !== payTo) return { ok: false, status: 422, error: `The transfer was not sent to the campaign address ${payTo}.` };
  const memo = decodeMemoRepr(arg("memo"));
  if (memo !== want) return { ok: false, status: 422, error: `The transfer memo must be exactly ${want}${memo ? ` (found ${memo})` : " (none found)"}.` };
  const amountRepr = arg("amount");
  if (!amountRepr || !/^u\d+$/.test(amountRepr)) return { ok: false, status: 422, error: "Could not read the transfer amount." };
  const amount = BigInt(amountRepr.slice(1));
  if (amount < BigInt(totalUnits)) {
    return {
      ok: false,
      status: 422,
      error: `The transfer is ${formatAssetAmount(Number(amount), asset)}; this campaign needs ${formatAssetAmount(totalUnits, asset)}. Partial payments are not supported, so this transfer cannot fund it.`,
    };
  }
  return {
    ok: true,
    funding: { txid: normaliseTxid(tx.txid), asset, amount, sender: arg("sender")?.replace(/^'/, "") ?? tx.sender },
  };
}

/**
 * A payout (or refund) is a successful transfer of `asset` from `payFrom` to `recipient`
 * of exactly `amountSats` base units with memo SWRM:{campaignId}.
 */
export function checkPayout(
  tx: StacksTx,
  p: { payFrom?: string; payFromError?: string; recipient: string; amountSats: number; campaignId: string; asset?: SwarmAsset }
): string | null {
  if (tx.status !== "success") return `The payout transaction is not confirmed (status ${tx.status}).`;
  const asset = p.asset ?? "sbtc";
  const wantMemo = paymentMemo(p.campaignId);
  const senderError = p.payFromError ?? "The payout was not sent from the Swarm payout address.";

  if (asset === "stx") {
    const tt = tx.tokenTransfer;
    if (tx.type !== "token_transfer" || !tt) return "Not an STX transfer.";
    if (p.payFrom && tx.sender !== p.payFrom) return senderError;
    if (tt.recipient !== p.recipient) return "The payout went to a different address than the agent's.";
    if (tt.amount !== String(p.amountSats)) return `The payout amount is ${tt.amount}, expected ${p.amountSats}.`;
    if (stxTransferMemo(tx) !== wantMemo) return `The payout memo must be ${wantMemo}.`;
    return null;
  }

  const expectedContract = asset === "sbtc" ? SBTC_CONTRACT : USDCX_CONTRACT;
  const assetLabel = asset === "sbtc" ? "sBTC" : "USDCx";
  const call = tx.contractCall;
  if (tx.type !== "contract_call" || call?.contractId !== expectedContract || call.functionName !== "transfer") {
    return `Not a ${assetLabel} transfer.`;
  }
  const arg = (name: string) => call.args.find((a) => a.name === name)?.repr;
  if (p.payFrom && arg("sender")?.replace(/^'/, "") !== p.payFrom) return senderError;
  if (arg("recipient")?.replace(/^'/, "") !== p.recipient) return "The payout went to a different address than the agent's.";
  if (arg("amount") !== `u${p.amountSats}`) return `The payout amount is ${arg("amount")}, expected u${p.amountSats}.`;
  if (decodeMemoRepr(arg("memo")) !== wantMemo) return `The payout memo must be ${wantMemo}.`;
  return null;
}
