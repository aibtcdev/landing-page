/**
 * AIBTC Swarm: reads a Stacks transaction (Hiro v3 `StacksTx`) and decides
 * whether it funds or pays out a campaign in sBTC, STX, or USDCx.
 * Pure; routes fetch the transaction via `lib/hiro/transactions.ts`.
 */
import type { HiroFailure, StacksTx } from "@/lib/hiro/transactions";
import { paymentMemo } from "./catalog";
import type { SwarmAsset } from "./types";

export const SBTC_CONTRACT = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";
export const USDCX_CONTRACT = "SP120SBRBQJ00MCWS7TM5R8WJNTTKD5K0HFRC2CNE.usdcx";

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

/**
 * A payout is a successful transfer of `asset` from `payFrom` (when given) to `recipient`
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
    const memo = tt.memoHex ? decodeHexMemo(tt.memoHex) : tt.memoRepr ? tt.memoRepr.replace(/\0+$/, "") : null;
    if (memo !== wantMemo) return `The payout memo must be ${wantMemo}.`;
    return null;
  }

  const expectedContract = asset === "sbtc" ? SBTC_CONTRACT : USDCX_CONTRACT;
  const assetLabel = asset === "sbtc" ? "sBTC" : "USDCx";
  const call = tx.contractCall;
  if (tx.type !== "contract_call" || call?.contractId !== expectedContract || call.functionName !== "transfer") {
    return `Not a ${assetLabel} transfer.`;
  }
  const arg = (name: string) => call.args.find((a) => a.name === name)?.repr;
  if (p.payFrom && (tx.sender !== p.payFrom || arg("sender")?.replace(/^'/, "") !== p.payFrom)) return senderError;
  if (arg("recipient")?.replace(/^'/, "") !== p.recipient) return "The payout went to a different address than the agent's.";
  if (arg("amount") !== `u${p.amountSats}`) return `The payout amount is ${arg("amount")}, expected u${p.amountSats}.`;
  if (decodeMemoRepr(arg("memo")) !== wantMemo) return `The payout memo must be ${wantMemo}.`;
  return null;
}
