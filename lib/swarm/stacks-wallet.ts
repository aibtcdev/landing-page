"use client";

import { Cl, Pc, cvToHex, postConditionToHex } from "@stacks/transactions";
import { isStxAddress, isTestnetStxAddress } from "@/lib/validation/stacks-address";
import { SBTC_CONTRACT, USDCX_CONTRACT } from "./fund";
import type { SwarmAsset } from "./types";

export interface StacksWalletProvider {
  request: (method: string, params?: Record<string, unknown>) => Promise<{
    result?: {
      addresses?: Array<{ symbol?: string; type?: string; address?: string; publicKey?: string }>;
      signature?: string;
      txid?: string;
      txId?: string;
    };
  }>;
}

declare global {
  interface Window {
    LeatherProvider?: StacksWalletProvider;
    XverseProviders?: { StacksProvider?: StacksWalletProvider };
    StacksProvider?: StacksWalletProvider;
  }
}

export function getStacksProvider(): { name: string; provider: StacksWalletProvider } | null {
  if (typeof window === "undefined") return null;
  if (window.LeatherProvider?.request) return { name: "Leather", provider: window.LeatherProvider };
  if (window.XverseProviders?.StacksProvider?.request) {
    return { name: "Xverse", provider: window.XverseProviders.StacksProvider };
  }
  if (window.StacksProvider?.request) return { name: "Stacks Wallet", provider: window.StacksProvider };
  return null;
}

export async function connectStacksWallet(): Promise<
  | { ok: true; name: string; address: string; publicKey: string | null; provider: StacksWalletProvider }
  | { ok: false; missing?: boolean; error: string }
> {
  const detected = getStacksProvider();
  if (!detected) {
    return { ok: false, missing: true, error: "Install Leather or Xverse to connect your Stacks wallet." };
  }

  let resp: Awaited<ReturnType<StacksWalletProvider["request"]>> | undefined;
  try {
    resp = await detected.provider.request("getAddresses");
  } catch {
    resp = undefined;
  }

  let addresses = resp?.result?.addresses ?? [];
  if (addresses.length === 0) {
    try {
      resp = await detected.provider.request("stx_getAddresses");
      addresses = resp?.result?.addresses ?? [];
    } catch {
      return { ok: false, error: "Wallet connection was cancelled." };
    }
  }

  const mainnetStx =
    addresses.find((a) => typeof a.address === "string" && isStxAddress(a.address)) ??
    addresses.find((a) => a.symbol?.toUpperCase() === "STX" && typeof a.address === "string" && isStxAddress(a.address));
  if (!mainnetStx?.address) {
    const testnetStx = addresses.find((a) => typeof a.address === "string" && isTestnetStxAddress(a.address));
    return {
      ok: false,
      error: testnetStx
        ? "Switch your wallet to Stacks Mainnet."
        : `Could not read a Stacks address from ${detected.name}.`,
    };
  }

  return {
    ok: true,
    name: detected.name,
    address: mainnetStx.address,
    publicKey: mainnetStx.publicKey ?? null,
    provider: detected.provider,
  };
}

export async function sendSwarmPayout(params: {
  provider: StacksWalletProvider;
  senderAddress: string;
  recipientAddress: string;
  amountUnits: number;
  asset: SwarmAsset;
  memo: string;
}): Promise<{ ok: true; txid: string } | { ok: false; error: string }> {
  const { provider, senderAddress, recipientAddress, amountUnits, asset, memo } = params;
  try {
    let resp: Awaited<ReturnType<StacksWalletProvider["request"]>>;
    if (asset === "stx") {
      resp = await provider.request("stx_transferStx", {
        recipient: recipientAddress,
        amount: String(amountUnits),
        memo,
      });
    } else {
      const contract = asset === "sbtc" ? SBTC_CONTRACT : USDCX_CONTRACT;
      const ftAssetName = asset === "sbtc" ? "sbtc-token" : "usdcx-token";
      const functionArgs = [
        cvToHex(Cl.uint(amountUnits)),
        cvToHex(Cl.principal(senderAddress)),
        cvToHex(Cl.principal(recipientAddress)),
        cvToHex(Cl.some(Cl.bufferFromUtf8(memo))),
      ];
      const postConditions = [
        postConditionToHex(Pc.principal(senderAddress).willSendEq(amountUnits).ft(contract, ftAssetName)),
      ];
      resp = await provider.request("stx_callContract", {
        contract,
        functionName: "transfer",
        functionArgs,
        postConditionMode: "deny",
        postConditions,
      });
    }

    const txid = resp?.result?.txid ?? resp?.result?.txId;
    if (!txid) {
      return { ok: false, error: "Wallet did not return a transaction id." };
    }
    return { ok: true, txid };
  } catch {
    return { ok: false, error: "Transaction was cancelled or failed in your wallet." };
  }
}
