"use client";

/**
 * Pay for a swarm from its manage page: the full plan in sBTC with memo
 * SWRM:{id}, then the transaction id, which /fund checks on-chain.
 */
import { useState, type FormEvent } from "react";
import { ASSET_META, isSwarmAsset } from "@/lib/swarm/catalog";
import { TXID } from "@/lib/swarm/fund";
import type { Campaign } from "@/lib/swarm/types";
import { CopyField, SatsAmount, TextField, UsdEstimate, useBtcUsd } from "./form";

export interface PaymentInfo {
  method: string;
  memo: string;
  address: string | null;
  totalSats: number;
}

export default function TopUp({
  campaign,
  payment,
  onFunded,
}: {
  campaign: Pick<Campaign, "id" | "status" | "funded" | "taste" | "rewardSats" | "maxResults">;
  payment: PaymentInfo;
  onFunded: (message: string) => void;
}) {
  const btcUsd = useBtcUsd();
  const [txid, setTxid] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);
  const onTaste = campaign.status === "live" && !campaign.funded;
  const asset = isSwarmAsset(payment.method) ? payment.method : "sbtc";
  const assetLabel = ASSET_META[asset].symbol;

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    if (checking) return;
    setSubmitError(null);
    const value = txid.trim();
    if (!TXID.test(value)) {
      setError("Paste the 64-character transaction id (it may start with 0x).");
      requestAnimationFrame(() => document.getElementById("field-txid")?.focus());
      return;
    }
    setError(null);
    setChecking(true);
    try {
      const res = await fetch(`/api/swarm/campaigns/${campaign.id}/fund`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ txid: value }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        setSubmitError(body.error ?? `Could not check the payment (HTTP ${res.status}).`);
        return;
      }
      setTxid("");
      onFunded(onTaste ? "Payment confirmed. Your swarm is topped up." : "Payment confirmed. Your swarm is live.");
    } catch {
      setSubmitError("Network error: the payment was not checked. Try again.");
    } finally {
      setChecking(false);
    }
  }

  return (
    <section aria-labelledby="top-up" className="panel rounded-2xl !border-[#F7931A]/30 p-6 max-md:p-5">
      <h2 id="top-up" className="text-[17px] font-medium text-white">
        {onTaste ? "Top up to keep it going" : "Pay to go live"}
      </h2>
      <p className="mt-1 max-w-[62ch] text-[14px] text-white/60">
        {onTaste
          ? "This pays for your full plan. Agents then earn your reward until the results run out. Unused budget comes back when it ends."
          : "Your swarm goes live once this payment confirms. Unused budget comes back when it ends."}
      </p>

      <dl className="mt-5 grid gap-4 text-[14px] md:grid-cols-2">
        <div>
          <dt className="text-[12px] text-white/50">Amount</dt>
          <dd className="mt-0.5 text-white/85">
            <SatsAmount sats={payment.totalSats} asset={asset} />
          </dd>
          {(asset === "sbtc" && btcUsd) || asset === "usdcx" ? (
            <dd className="mt-1 text-[13px] text-white/55">
              <UsdEstimate sats={payment.totalSats} btcUsd={btcUsd} asset={asset} />
            </dd>
          ) : null}
        </div>
        <div>
          <dt className="text-[12px] text-white/50">Memo (required)</dt>
          <dd className="mt-1">
            <CopyField value={payment.memo} copyLabel="Copy memo" />
          </dd>
        </div>
        <div className="md:col-span-2">
          <dt className="text-[12px] text-white/50">Send {assetLabel} to</dt>
          <dd className="mt-1">
            {payment.address ? (
              <CopyField value={payment.address} copyLabel="Copy payment address" tone="plain" />
            ) : (
              <span className="text-white/70">Payments are not open on this deployment yet, so nothing can be sent.</span>
            )}
          </dd>
        </div>
      </dl>

      <ol className="mt-5 space-y-1.5 border-t border-white/[0.08] pt-4 text-[13px] leading-relaxed text-white/65">
        <li>1. Send exactly the amount above from any Stacks wallet, with the memo. Without the memo the payment cannot be matched.</li>
        <li>2. When it confirms (about a minute), paste the transaction id below.</li>
      </ol>

      {payment.address && (
        <form onSubmit={onSubmit} noValidate className="mt-4 grid gap-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-end">
          <TextField field="txid" label="Transaction id" value={txid} onChange={setTxid} error={error ?? undefined} placeholder="0x…" autoComplete="off" />
          <button type="submit" disabled={checking} aria-busy={checking} className="btn-primary px-5 py-3 text-[15px] disabled:opacity-60 md:mb-[1px]">
            {checking ? "Checking…" : "Check payment"}
          </button>
        </form>
      )}
      {submitError && (
        <div role="alert" className="mt-4 rounded-xl border border-red-400/40 bg-red-400/[0.08] px-4 py-3 text-[13px] leading-relaxed text-red-200">
          {submitError}
        </div>
      )}
    </section>
  );
}
