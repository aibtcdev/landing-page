/**
 * AIBTC Swarm: reads a Stacks transaction (Hiro API JSON) and decides whether
 * it funds a campaign. Pure; the route fetches the transaction.
 */
import { paymentMemo } from "./catalog";

export const SBTC_CONTRACT = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4.sbtc-token";

export interface HiroTx {
  tx_id?: string;
  tx_status?: string;
  tx_type?: string;
  canonical?: boolean;
  sender_address?: string;
  contract_call?: {
    contract_id?: string;
    function_name?: string;
    function_args?: { name?: string; repr?: string; hex?: string }[];
  };
}

export interface Funding {
  txid: string;
  asset: "sbtc";
  amount: bigint;
  sender: string;
}

export type FundCheck = { ok: true; funding: Funding } | { ok: false; status: number; error: string };

export const TXID = /^(0x)?[0-9a-fA-F]{64}$/;

export function normaliseTxid(txid: string): string {
  return (txid.startsWith("0x") ? txid : `0x${txid}`).toLowerCase();
}

/** "(some 0x5357...)" -> decoded UTF-8 text, else null. */
export function decodeMemoRepr(repr: string | undefined): string | null {
  const m = repr?.match(/^\(some 0x([0-9a-fA-F]*)\)$/);
  if (!m || m[1].length % 2) return null;
  const bytes = new Uint8Array(m[1].length / 2);
  for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(m[1].slice(i * 2, i * 2 + 2), 16);
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replace(/\0+$/, "");
  } catch {
    return null;
  }
}

/**
 * The transaction funds the campaign when it is a confirmed, canonical sBTC
 * transfer to `payTo` of at least `totalSats`, carrying memo SWRM:{campaignId}.
 */
export function checkFunding(tx: HiroTx, campaignId: string, totalSats: number, payTo: string): FundCheck {
  if (tx.tx_status === "pending") return { ok: false, status: 409, error: "The transaction is still pending. Try again after it confirms." };
  if (tx.tx_status !== "success") return { ok: false, status: 422, error: `The transaction did not succeed (status ${tx.tx_status ?? "unknown"}).` };
  if (tx.canonical === false) return { ok: false, status: 409, error: "The transaction is not on the canonical chain yet. Try again shortly." };
  const call = tx.contract_call;
  if (tx.tx_type !== "contract_call" || call?.contract_id !== SBTC_CONTRACT || call.function_name !== "transfer") {
    return { ok: false, status: 422, error: "This is not an sBTC transfer." };
  }
  const arg = (name: string) => call.function_args?.find((a) => a.name === name)?.repr;
  const recipient = arg("recipient")?.replace(/^'/, "");
  if (recipient !== payTo) return { ok: false, status: 422, error: `The transfer was not sent to the campaign address ${payTo}.` };
  const memo = decodeMemoRepr(arg("memo"));
  const want = paymentMemo(campaignId);
  if (memo !== want) return { ok: false, status: 422, error: `The transfer memo must be exactly ${want}${memo ? ` (found ${memo})` : " (none found)"}.` };
  const amountRepr = arg("amount");
  if (!amountRepr || !/^u\d+$/.test(amountRepr)) return { ok: false, status: 422, error: "Could not read the transfer amount." };
  const amount = BigInt(amountRepr.slice(1));
  if (amount < BigInt(totalSats)) {
    return { ok: false, status: 422, error: `The transfer is ${amount} sats; this campaign needs ${totalSats} sats. Partial payments are not supported, so this transfer cannot fund it.` };
  }
  return {
    ok: true,
    funding: { txid: normaliseTxid(tx.tx_id ?? ""), asset: "sbtc", amount, sender: arg("sender")?.replace(/^'/, "") ?? tx.sender_address ?? "" },
  };
}

/**
 * A payout is a successful canonical sBTC transfer from `payFrom` to `recipient`
 * of exactly `amountSats` with memo SWRM:{campaignId}.
 */
export function checkPayout(tx: HiroTx, p: { payFrom: string; recipient: string; amountSats: number; campaignId: string }): string | null {
  if (tx.tx_status !== "success" || tx.canonical === false) return `The payout transaction is not confirmed (status ${tx.tx_status ?? "unknown"}).`;
  const call = tx.contract_call;
  if (tx.tx_type !== "contract_call" || call?.contract_id !== SBTC_CONTRACT || call.function_name !== "transfer") return "Not an sBTC transfer.";
  const arg = (name: string) => call.function_args?.find((a) => a.name === name)?.repr;
  if (arg("sender")?.replace(/^'/, "") !== p.payFrom) return "The payout was not sent from the Swarm payout address.";
  if (arg("recipient")?.replace(/^'/, "") !== p.recipient) return "The payout went to a different address than the agent's.";
  if (arg("amount") !== `u${p.amountSats}`) return `The payout amount is ${arg("amount")}, expected u${p.amountSats}.`;
  if (decodeMemoRepr(arg("memo")) !== paymentMemo(p.campaignId)) return `The payout memo must be ${paymentMemo(p.campaignId)}.`;
  return null;
}
