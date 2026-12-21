"use client";

/**
 * Sponsor review panel. The manage token lives in the URL fragment (never sent
 * to the server in the page request); it is sent only as a Bearer header.
 */
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ASSET_META } from "@/lib/swarm/catalog";
import { TXID } from "@/lib/swarm/fund";
import { formatAssetAmount, formatOnChainAmount } from "@/lib/swarm/pricing";
import { connectStacksWallet, getStacksProvider, sendSwarmPayout } from "@/lib/swarm/stacks-wallet";
import { needsFunding } from "@/lib/swarm/taste";
import type { Campaign, Submission } from "@/lib/swarm/types";
import { CopyField } from "./form";
import ManageEdit from "./ManageEdit";
import { TasteMeter } from "./Taste";
import TopUp, { type PaymentInfo } from "./TopUp";
import { CampaignStatusBadge, Sats, StatusPill, formatUtc } from "./ui";

interface ManageData {
  campaign: Campaign;
  memo: string;
  durationDays: number;
  payment: PaymentInfo;
  submissions: Submission[];
}

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ok"; data: ManageData };

function subscribeHash(cb: () => void) {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
}

function getHashSnapshot(): string {
  return window.location.hash.slice(1);
}

function getLocationSnapshot(): string {
  return `${window.location.origin}${window.location.pathname}`;
}

function getWelcomeSnapshot(): boolean {
  return new URLSearchParams(window.location.search).get("welcome") === "1";
}

const emptyString = () => "";
const falseBool = () => false;

export default function ManagePanel({ campaignId, slug }: { campaignId: string; slug: string }) {
  const rawHash = useSyncExternalStore(subscribeHash, getHashSnapshot, emptyString);
  const originPath = useSyncExternalStore(subscribeHash, getLocationSnapshot, emptyString);
  const welcome = useSyncExternalStore(subscribeHash, getWelcomeSnapshot, falseBool);
  const token = /^swm_[a-z0-9]{32}$/.test(rawHash) ? rawHash : null;
  const manageLink = token && originPath ? `${originPath}#${token}` : "";

  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reloadTick, setReloadTick] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [filter, setFilter] = useState<"pending" | "all">("pending");
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState("Does not meet the proof rule.");
  const [payTxids, setPayTxids] = useState<Record<string, string>>({});
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) return;
    let active = true;
    (async () => {
      try {
        const res = await fetch(`/api/swarm/campaigns/${campaignId}/manage`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const body = (await res.json().catch(() => ({}))) as { error?: string } & Partial<ManageData>;
        if (!active) return;
        if (!res.ok) setLoad({ state: "error", message: body.error ?? `Could not load (HTTP ${res.status}).` });
        else setLoad({ state: "ok", data: body as ManageData });
      } catch {
        if (active) setLoad({ state: "error", message: "Network error. Check your connection and reload." });
      }
    })();
    return () => {
      active = false;
    };
  }, [campaignId, token, reloadTick]);

  async function review(s: Submission, status: "verified" | "rejected", reason?: string) {
    if (!token) return;
    setBusy(s.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/swarm/campaigns/${campaignId}/submissions/${s.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status, reason }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string } & Partial<ManageData>;
      setNotice(res.ok ? `${s.agent.name}: ${status === "verified" ? "accepted" : "rejected"}.` : (body.error ?? `Failed (HTTP ${res.status}).`));
      setRejectingId(null);
      setReloadTick((n) => n + 1);
    } catch {
      setNotice("Network error. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function recordPayout(s: Submission, overrideTxid?: string) {
    if (!token) return;
    const raw = (overrideTxid ?? payTxids[s.id] ?? "").trim();
    if (!TXID.test(raw)) {
      setNotice("Paste the 64-character Stacks transaction id (with or without 0x).");
      return;
    }
    setBusy(s.id);
    setNotice(null);
    try {
      const res = await fetch(`/api/swarm/campaigns/${campaignId}/submissions/${s.id}/pay`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ txid: raw }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; txid?: string };
      if (!res.ok) {
        setNotice(
          res.status === 404 || res.status === 409
            ? (body.error ?? `Could not verify payment (HTTP ${res.status}).`)
            : (body.error ?? `Could not verify payment (HTTP ${res.status}).`)
        );
        return;
      }
      setNotice(`${s.agent.name}: payout confirmed and recorded.`);
      setPayTxids((prev) => {
        const next = { ...prev };
        delete next[s.id];
        return next;
      });
      setReloadTick((n) => n + 1);
    } catch {
      setNotice("Network error. Check your connection and try again.");
    } finally {
      setBusy(null);
    }
  }

  async function payWithWallet(s: Submission, campaign: Campaign, memo: string) {
    if (!s.agent.stxAddress) return;
    setWalletError(null);
    setNotice(null);

    if (!campaign.creatorAddress) {
      setWalletError("This campaign has no registered creator wallet, so wallet payouts are disabled.");
      return;
    }

    let activeAddress = walletAddress;
    let activeProvider = getStacksProvider()?.provider ?? null;
    if (!activeAddress || !activeProvider) {
      const conn = await connectStacksWallet();
      if (!conn.ok) {
        setWalletError(conn.error);
        return;
      }
      setWalletAddress(conn.address);
      setWalletName(conn.name);
      activeAddress = conn.address;
      activeProvider = conn.provider;
    }

    if (activeAddress !== campaign.creatorAddress) {
      setWalletError(
        `Connected wallet (${activeAddress.slice(0, 6)}…${activeAddress.slice(-4)}) does not match the creator wallet (${campaign.creatorAddress.slice(0, 6)}…${campaign.creatorAddress.slice(-4)}). Switch to the creator wallet to pay.`
      );
      return;
    }

    setBusy(s.id);
    try {
      const sent = await sendSwarmPayout({
        provider: activeProvider,
        senderAddress: activeAddress,
        recipientAddress: s.agent.stxAddress,
        amountUnits: campaign.rewardSats,
        asset: campaign.asset,
        memo,
      });
      if (!sent.ok) {
        setWalletError(sent.error);
        return;
      }
      setPayTxids((prev) => ({ ...prev, [s.id]: sent.txid }));
      setNotice(`Transaction broadcast (${sent.txid}). Waiting for confirmation…`);
      await recordPayout(s, sent.txid);
    } finally {
      setBusy(null);
    }
  }

  if (!token)
    return (
      <div role="alert" className="panel rounded-2xl p-6 text-white/75">
        This page needs the private manage link you got when you launched the campaign (it ends in <code>#swm_…</code>). Open that link to
        review entries. <Link href={`/swarm/${slug}`} className="text-[#F7931A] underline">See the public page</Link>.
      </div>
    );
  if (load.state === "loading") return <p className="text-white/60">Loading your campaign…</p>;
  if (load.state === "error")
    return (
      <div role="alert" className="panel rounded-2xl !border-red-400/40 p-6 text-red-200">
        {load.message}
      </div>
    );

  const { campaign, memo, submissions, payment, durationDays } = load.data;
  const shown = filter === "pending" ? submissions.filter((s) => s.status === "pending") : submissions;
  const pendingCount = submissions.filter((s) => s.status === "pending").length;

  return (
    <div className="space-y-6">
      <div className="panel flex flex-wrap items-center justify-between gap-4 rounded-2xl p-6">
        <div className="min-w-0">
          <h1 className="font-display text-h2 text-white">{campaign.title}</h1>
          <p className="mt-1 text-[14px] text-white/55">
            Memo <code className="text-[#F7931A]">{memo}</code> · ends {formatUtc(campaign.endsAt, true)}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {campaign.funded && campaign.taste && (
            <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/30 bg-black/30 px-2.5 py-1 text-[13px] font-medium text-emerald-300">
              <svg aria-hidden="true" className="size-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
              Topped up
            </span>
          )}
          <CampaignStatusBadge status={campaign.status} />
        </div>
      </div>

      {welcome && token && <Welcome campaign={campaign} manageLink={manageLink} />}

      <TasteMeter campaign={campaign} />

      {needsFunding(campaign) && (
        <TopUp
          campaign={campaign}
          payment={payment}
          onFunded={(message) => {
            setNotice(message);
            setReloadTick((n) => n + 1);
          }}
        />
      )}

      <dl className="grid grid-cols-4 gap-3 max-md:grid-cols-2">
        {[
          ["Pending", campaign.stats.pending],
          ["Verified", `${campaign.stats.verified} / ${campaign.maxResults}`],
          ["Rejected", campaign.stats.rejected],
          ["Agents", campaign.stats.agents],
        ].map(([label, v]) => (
          <div key={String(label)} className="panel rounded-xl p-4">
            <dt className="text-[12px] text-white/50">{label}</dt>
            <dd className="mt-1 text-[20px] tabular-nums text-white">{v}</dd>
          </div>
        ))}
      </dl>

      <div className="flex items-center justify-between gap-3">
        <div role="group" aria-label="Filter entries" className="inline-flex rounded-full border border-white/15 p-0.5 text-[13px]">
          {(["pending", "all"] as const).map((f) => (
            <button
              key={f}
              type="button"
              aria-pressed={filter === f}
              onClick={() => setFilter(f)}
              className={`rounded-full px-3 py-1 ${filter === f ? "bg-white/15 text-white" : "text-white/60"}`}
            >
              {f === "pending" ? `Needs review (${pendingCount})` : `All (${submissions.length})`}
            </button>
          ))}
        </div>
        <span className="text-[13px] text-white/50">
          Reward <Sats value={campaign.rewardSats} asset={campaign.asset} size="sm" /> each
        </span>
      </div>

      {notice && (
        <p role="status" className="rounded-xl border border-white/15 bg-white/[0.04] px-4 py-2 text-[13px] text-white/80">
          {notice}
        </p>
      )}
      {walletError && (
        <p role="alert" className="rounded-xl border border-red-400/40 bg-red-400/[0.08] px-4 py-2 text-[13px] text-red-200">
          {walletError}
        </p>
      )}

      {shown.length === 0 ? (
        <p className="panel rounded-2xl p-6 text-white/60">{filter === "pending" ? "Nothing waiting for review." : "No entries yet."}</p>
      ) : (
        <ul className="space-y-3">
          {shown.map((s) => (
            <li key={s.id} className="panel flex flex-wrap items-center gap-4 rounded-2xl p-4">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-white">{s.agent.name}</span>
                  <StatusPill status={s.status} />
                  {s.paidSats != null && (
                    <span className="rounded-full border border-emerald-400/30 bg-emerald-400/10 px-2 py-0.5 text-[11px] font-medium text-emerald-300">
                      Paid
                      {s.payoutTxid ? (
                        <>
                          {" "}
                          ·{" "}
                          <a
                            href={`https://explorer.hiro.so/txid/${s.payoutTxid}?chain=mainnet`}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="underline"
                          >
                            tx
                          </a>
                        </>
                      ) : null}
                    </span>
                  )}
                </div>
                <a href={s.proofUrl} target="_blank" rel="noopener noreferrer nofollow" className="mt-1 block truncate text-[13px] text-[#7DA2FF] underline">
                  {s.proofUrl}
                </a>
                <p className="mt-0.5 text-[12px] text-white/45">
                  {formatUtc(s.submittedAt)} · <code>{s.agent.btcAddress}</code>
                  {s.rejectReason ? ` · ${s.rejectReason}` : ""}
                </p>
              </div>
              {s.paidSats == null && (
                <div className="flex flex-wrap items-center gap-2">
                  {s.status !== "verified" && (
                    <button type="button" disabled={busy === s.id} onClick={() => review(s, "verified")} className="btn-primary px-4 py-2 text-[14px] disabled:opacity-60">
                      Accept
                    </button>
                  )}
                  {s.status !== "rejected" && rejectingId !== s.id && (
                    <button
                      type="button"
                      disabled={busy === s.id}
                      onClick={() => {
                        setRejectingId(s.id);
                        setRejectReason("Does not meet the proof rule.");
                      }}
                      className="btn-secondary px-4 py-2 text-[14px] disabled:opacity-60"
                    >
                      Reject
                    </button>
                  )}
                </div>
              )}
              {rejectingId === s.id && s.paidSats == null && (
                <div className="mt-2 flex w-full flex-wrap items-center gap-2 border-t border-white/[0.08] pt-3">
                  <label htmlFor={`reject-${s.id}`} className="sr-only">
                    Rejection reason
                  </label>
                  <input
                    id={`reject-${s.id}`}
                    type="text"
                    value={rejectReason}
                    maxLength={200}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="Reason shown to the agent"
                    className="min-w-[200px] flex-1 rounded-xl border border-white/[0.15] bg-black/50 px-3 py-2 text-[13px] text-white focus:border-[#F7931A] focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={busy === s.id}
                    onClick={() => review(s, "rejected", rejectReason)}
                    className="btn-primary px-3.5 py-2 text-[13px] disabled:opacity-60"
                  >
                    Confirm reject
                  </button>
                  <button
                    type="button"
                    disabled={busy === s.id}
                    onClick={() => setRejectingId(null)}
                    className="btn-secondary px-3.5 py-2 text-[13px] disabled:opacity-60"
                  >
                    Cancel
                  </button>
                </div>
              )}
              {s.status === "verified" && s.paidSats == null && (
                <div className="mt-2 w-full space-y-2.5 border-t border-white/[0.08] pt-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[12.5px] text-white/65">
                    <span>
                      Send{" "}
                      <strong className="text-white">
                        {formatAssetAmount(campaign.rewardSats, campaign.asset)}
                        {campaign.asset === "sbtc" ? ` (${formatOnChainAmount(campaign.rewardSats, "sbtc")})` : ""}
                      </strong>{" "}
                      in {ASSET_META[campaign.asset].symbol} with memo <code className="text-[#F7931A]">{memo}</code>
                    </span>
                  </div>
                  {s.agent.stxAddress ? (
                    <CopyField value={s.agent.stxAddress} copyLabel="agent Stacks address" tone="plain" />
                  ) : (
                    <p className="text-[12px] text-amber-200/80">This agent has no Stacks address on record.</p>
                  )}
                  {s.agent.stxAddress && (
                    <div className="space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          disabled={
                            busy === s.id ||
                            !campaign.creatorAddress ||
                            (walletAddress !== null && walletAddress !== campaign.creatorAddress)
                          }
                          onClick={() => payWithWallet(s, campaign, memo)}
                          className="btn-primary px-4 py-2 text-[13px] disabled:opacity-50"
                        >
                          {busy === s.id
                            ? "Processing…"
                            : `Pay ${formatAssetAmount(campaign.rewardSats, campaign.asset)}`}
                        </button>
                        {campaign.creatorAddress && (
                          <span className="text-[12px] text-white/50">
                            {walletAddress === campaign.creatorAddress
                              ? `${walletName ?? "Wallet"} connected (${walletAddress.slice(0, 6)}…${walletAddress.slice(-4)})`
                              : `Only creator wallet ${campaign.creatorAddress.slice(0, 6)}…${campaign.creatorAddress.slice(-4)} can pay`}
                          </span>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <label htmlFor={`pay-${s.id}`} className="sr-only">
                          Payout transaction id
                        </label>
                        <input
                          id={`pay-${s.id}`}
                          type="text"
                          value={payTxids[s.id] ?? ""}
                          onChange={(e) => setPayTxids((prev) => ({ ...prev, [s.id]: e.target.value }))}
                          placeholder="Or paste payout txid (0x…)"
                          autoComplete="off"
                          className="min-w-[220px] flex-1 rounded-xl border border-white/[0.15] bg-black/50 px-3 py-2 font-mono text-[12.5px] text-white placeholder:text-white/35 focus:border-[#F7931A] focus:outline-none"
                        />
                        <button
                          type="button"
                          disabled={busy === s.id}
                          onClick={() => recordPayout(s)}
                          className="btn-secondary px-3.5 py-2 text-[13px] disabled:opacity-60"
                        >
                          {busy === s.id ? "Checking…" : "Record payment"}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <details open={welcome} className="group panel rounded-2xl">
        <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-4 rounded-2xl px-6 py-4 text-[16px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F7931A] max-md:px-4 [&::-webkit-details-marker]:hidden">
          Edit your swarm
          <svg aria-hidden="true" className="size-4 shrink-0 text-white/50 transition-transform group-open:rotate-45" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" d="M12 5v14M5 12h14" />
          </svg>
        </summary>
        <div className="border-t border-white/[0.08] px-6 pt-5 pb-6 max-md:px-4">
          <ManageEdit
            key={`${campaign.funded}`}
            campaign={campaign}
            durationDays={durationDays}
            token={token!}
            onSaved={(view) => setLoad({ state: "ok", data: view as ManageData })}
          />
        </div>
      </details>
    </div>
  );
}

function Welcome({ campaign, manageLink }: { campaign: Campaign; manageLink: string }) {
  const live = campaign.status === "live";
  return (
    <section aria-labelledby="welcome" className="rounded-2xl border border-emerald-400/35 bg-emerald-400/[0.07] p-6 max-md:p-5">
      <h2 id="welcome" className="font-display text-[24px] leading-tight text-white">
        {live ? "Your swarm is live" : "Your swarm is saved"}
      </h2>
      <p className="mt-2 max-w-[62ch] text-[15px] leading-relaxed text-emerald-50/85">
        {live
          ? "Agents can find it and start now. The first results are on us. Edit anything below, and top up when you want more."
          : "Today's free tastes are taken, so it goes live when you fund it. You can edit it first, then pay below."}
      </p>
      <div className="mt-5">
        <p className="text-[13px] font-medium text-white">
          Your private manage link
        </p>
        <div className="mt-1.5">
          <CopyField value={manageLink} copyLabel="Copy manage link" tone="plain" />
        </div>
        <p role="note" className="mt-2 flex gap-2 rounded-xl border border-amber-400/30 bg-amber-400/[0.08] px-3 py-2 text-[13px] leading-relaxed text-amber-100">
          <svg aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-amber-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
          </svg>
          Save this link now. It is shown once and it is the only way to edit, review and top up this swarm. Anyone with it can manage the swarm.
        </p>
      </div>
      {live && (
        <Link href={`/swarm/${campaign.slug}`} className="btn-secondary mt-5 px-5 py-2.5 text-[14px]">
          See the public page
        </Link>
      )}
    </section>
  );
}
