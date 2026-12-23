"use client";

/**
 * Sponsor review panel. The manage token lives in the URL fragment (never sent
 * to the server in the page request); it is sent only as a Bearer header.
 */
import Link from "next/link";
import { useEffect, useState, useSyncExternalStore } from "react";
import { ASSET_META, paymentMemo } from "@/lib/swarm/catalog";
import { TXID } from "@/lib/swarm/fund";
import { formatAssetAmount, formatOnChainAmount } from "@/lib/swarm/pricing";
import { connectStacksWallet, getStacksProvider, sendSwarmPayout } from "@/lib/swarm/stacks-wallet";
import type { Campaign, Submission } from "@/lib/swarm/types";
import { isStxAddress } from "@/lib/validation/stacks-address";
import { CopyField } from "./form";
import ManageEdit from "./ManageEdit";
import { CampaignStatusBadge, Sats, StatusPill, formatUtc } from "./ui";

interface ManageData {
  campaign: Campaign;
  memo: string;
  submissions: Submission[];
}

type Load =
  | { state: "loading" }
  | { state: "needs-token" }
  | { state: "error"; message: string }
  | { state: "ok"; data: ManageData };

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

const REJECT_REASONS = [
  "Does not meet the proof rule.",
  "Missing #ad or Sponsored disclosure.",
  "Wrong X or GitHub account.",
  "Duplicate submission.",
  "Broken or private link.",
] as const;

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
  const [filter, setFilter] = useState<"pending" | "ready" | "all">("pending");
  const [confirmBatchAccept, setConfirmBatchAccept] = useState(false);
  const [batchBusy, setBatchBusy] = useState(false);
  const [copiedPublic, setCopiedPublic] = useState(false);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<string>(REJECT_REASONS[0]);
  const [payTxids, setPayTxids] = useState<Record<string, string>>({});
  const [walletAddress, setWalletAddress] = useState<string | null>(null);
  const [walletName, setWalletName] = useState<string | null>(null);
  const [walletError, setWalletError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        if (token) {
          const res = await fetch(`/api/swarm/campaigns/${campaignId}/manage`, {
            headers: { Authorization: `Bearer ${token}` },
            cache: "no-store",
          });
          const body = (await res.json().catch(() => ({}))) as { error?: string } & Partial<ManageData>;
          if (!active) return;
          if (!res.ok) setLoad({ state: "error", message: body.error ?? `Could not load (HTTP ${res.status}).` });
          else setLoad({ state: "ok", data: body as ManageData });
        } else {
          const res = await fetch(`/api/swarm/campaigns/${campaignId}`, { cache: "no-store" });
          const body = (await res.json().catch(() => ({}))) as {
            error?: string;
            campaign?: Campaign;
            submissions?: Submission[];
          };
          if (!active) return;
          if (!res.ok) {
            setLoad({ state: "error", message: body.error ?? `Could not load (HTTP ${res.status}).` });
            return;
          }
          const hasCreatorWallet = Boolean(
            body.campaign?.creatorAddress && isStxAddress(body.campaign.creatorAddress)
          );
          if (hasCreatorWallet && body.campaign) {
            setLoad({
              state: "ok",
              data: {
                campaign: body.campaign,
                memo: paymentMemo(body.campaign.id),
                submissions: body.submissions ?? [],
              },
            });
          } else {
            setLoad({ state: "needs-token" });
          }
        }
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
    const raw = (overrideTxid ?? payTxids[s.id] ?? "").trim();
    if (!TXID.test(raw)) {
      setNotice("Paste the 64-character Stacks transaction id (with or without 0x).");
      return;
    }
    setBusy(s.id);
    setNotice(null);
    try {
      const headers: Record<string, string> = { "Content-Type": "application/json" };
      if (token) headers.Authorization = `Bearer ${token}`;
      const res = await fetch(`/api/swarm/campaigns/${campaignId}/submissions/${s.id}/pay`, {
        method: "POST",
        headers,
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

    const creatorWallet =
      campaign.creatorAddress && isStxAddress(campaign.creatorAddress) ? campaign.creatorAddress : null;
    if (!creatorWallet && !campaign.sourcePost) {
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

    if (creatorWallet && activeAddress !== creatorWallet) {
      setWalletError(
        `Connected wallet (${activeAddress.slice(0, 6)}…${activeAddress.slice(-4)}) does not match the creator wallet (${creatorWallet.slice(0, 6)}…${creatorWallet.slice(-4)}). Switch to the creator wallet to pay.`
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

  async function acceptAllPending(pendingSubmissions: Submission[]) {
    if (!token || pendingSubmissions.length === 0) return;
    setBatchBusy(true);
    setNotice(null);
    let okCount = 0;
    let failCount = 0;
    let stopReason: string | null = null;
    try {
      for (const s of pendingSubmissions) {
        try {
          const res = await fetch(`/api/swarm/campaigns/${campaignId}/submissions/${s.id}`, {
            method: "PATCH",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
            body: JSON.stringify({ status: "verified" }),
          });
          if (res.ok) {
            okCount += 1;
          } else {
            const body = (await res.json().catch(() => ({}))) as { error?: string };
            if (res.status === 429 || res.status === 409) {
              stopReason =
                body.error ??
                (res.status === 429
                  ? "Rate limit reached. Wait a moment and try again."
                  : "Campaign reached its maximum verified results.");
              break;
            }
            failCount += 1;
          }
        } catch {
          failCount += 1;
        }
      }
      setNotice(
        stopReason
          ? `Accepted ${okCount} before stopping: ${stopReason}`
          : failCount === 0
            ? `Accepted ${okCount} pending ${okCount === 1 ? "submission" : "submissions"}.`
            : `Accepted ${okCount}, failed ${failCount}.`
      );
      setReloadTick((n) => n + 1);
    } finally {
      setBatchBusy(false);
      setConfirmBatchAccept(false);
    }
  }

  async function copyPublicLink() {
    if (typeof window === "undefined") return;
    const url = `${window.location.origin}/swarm/${slug}`;
    try {
      await navigator.clipboard.writeText(url);
      setCopiedPublic(true);
      setTimeout(() => setCopiedPublic(false), 2000);
    } catch {
      setNotice(`Public link: ${url}`);
    }
  }

  if (load.state === "loading") return <p className="text-white/60">Loading your campaign…</p>;
  if (load.state === "needs-token")
    return (
      <div role="alert" className="panel rounded-2xl p-6 text-white/75">
        This page needs the private manage link you got when you launched the campaign (it ends in <code>#swm_…</code>). Open that link to
        review entries. <Link href={`/swarm/${slug}`} className="text-[#F7931A] underline">See the public page</Link>.
      </div>
    );
  if (load.state === "error")
    return (
      <div role="alert" className="panel rounded-2xl !border-red-400/40 p-6 text-red-200">
        {load.message}
      </div>
    );

  const { campaign, memo, submissions } = load.data;
  const creatorWallet =
    campaign.creatorAddress && isStxAddress(campaign.creatorAddress) ? campaign.creatorAddress : null;
  const pendingSubmissions = submissions.filter((s) => s.status === "pending");
  const pendingCount = pendingSubmissions.length;
  const readySubmissions = submissions.filter((s) => s.status === "verified" && s.paidSats == null);
  const readyCount = readySubmissions.length;
  const shown =
    filter === "pending" ? pendingSubmissions : filter === "ready" ? readySubmissions : submissions;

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
          <button
            type="button"
            onClick={copyPublicLink}
            className="btn-secondary px-3.5 py-1.5 text-[13px]"
          >
            {copiedPublic ? "Copied link" : "Copy public link"}
          </button>
          <CampaignStatusBadge status={campaign.status} />
        </div>
      </div>

      {!token && creatorWallet && (
        <p role="note" className="rounded-xl border border-white/15 bg-white/[0.04] px-4 py-3 text-[13px] leading-relaxed text-white/75">
          Creator wallet mode: payouts from <code className="text-[#F7931A]">{creatorWallet}</code> verify directly on-chain and accept pending entries automatically. Editing details or rejecting entries still requires the private <code>#swm_…</code> manage link.
        </p>
      )}

      {welcome && token && (
        <Welcome
          campaign={campaign}
          manageLink={manageLink}
          onCopyPublic={copyPublicLink}
          copiedPublic={copiedPublic}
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

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <div role="group" aria-label="Filter entries" className="inline-flex rounded-full border border-white/15 p-0.5 text-[13px]">
            {(["pending", "ready", "all"] as const).map((f) => (
              <button
                key={f}
                type="button"
                aria-pressed={filter === f}
                onClick={() => {
                  setFilter(f);
                  setConfirmBatchAccept(false);
                }}
                className={`cursor-pointer rounded-full px-3 py-1 transition-colors ${filter === f ? "bg-white/15 text-white" : "text-white/60 hover:text-white"}`}
              >
                {f === "pending"
                  ? `Needs review (${pendingCount})`
                  : f === "ready"
                    ? `Ready to pay (${readyCount})`
                    : `All (${submissions.length})`}
              </button>
            ))}
          </div>

          {token && filter === "pending" && pendingCount > 1 && (
            confirmBatchAccept ? (
              <div className="inline-flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => acceptAllPending(pendingSubmissions)}
                  className="btn-primary px-3 py-1.5 text-[12.5px] disabled:opacity-60"
                >
                  {batchBusy ? "Accepting…" : `Confirm accept all (${pendingCount})`}
                </button>
                <button
                  type="button"
                  disabled={batchBusy}
                  onClick={() => setConfirmBatchAccept(false)}
                  className="btn-secondary px-3 py-1.5 text-[12.5px] disabled:opacity-60"
                >
                  Cancel
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={batchBusy}
                onClick={() => setConfirmBatchAccept(true)}
                className="btn-secondary px-3 py-1.5 text-[12.5px] disabled:opacity-60"
              >
                Accept all pending ({pendingCount})
              </button>
            )
          )}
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
        <p className="panel rounded-2xl p-6 text-white/60">
          {filter === "pending"
            ? "Nothing waiting for review."
            : filter === "ready"
              ? "No verified entries waiting for payout."
              : "No entries yet."}
        </p>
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
              {token && s.paidSats == null && (
                <div className="flex flex-wrap items-center gap-2">
                  {s.status !== "verified" && (
                    <button type="button" disabled={busy === s.id || batchBusy} onClick={() => review(s, "verified")} className="btn-primary px-4 py-2 text-[14px] disabled:opacity-60">
                      Accept
                    </button>
                  )}
                  {s.status !== "rejected" && rejectingId !== s.id && (
                    <button
                      type="button"
                      disabled={busy === s.id || batchBusy}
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
              {token && rejectingId === s.id && s.paidSats == null && (
                <div className="mt-2 w-full space-y-2.5 border-t border-white/[0.08] pt-3">
                  <div className="flex flex-wrap gap-1.5" role="group" aria-label="Quick rejection reasons">
                    {REJECT_REASONS.map((r) => (
                      <button
                        key={r}
                        type="button"
                        onClick={() => setRejectReason(r)}
                        className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11.5px] transition-colors ${
                          rejectReason === r
                            ? "border-[#F7931A]/60 bg-[#F7931A]/15 text-[#FFB866]"
                            : "border-white/[0.12] bg-black/40 text-white/60 hover:border-white/25 hover:text-white"
                        }`}
                      >
                        {r}
                      </button>
                    ))}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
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
                      disabled={busy === s.id || batchBusy}
                      onClick={() => review(s, "rejected", rejectReason)}
                      className="btn-primary px-3.5 py-2 text-[13px] disabled:opacity-60"
                    >
                      Confirm reject
                    </button>
                    <button
                      type="button"
                      disabled={busy === s.id || batchBusy}
                      onClick={() => setRejectingId(null)}
                      className="btn-secondary px-3.5 py-2 text-[13px] disabled:opacity-60"
                    >
                      Cancel
                    </button>
                  </div>
                </div>
              )}
              {s.paidSats == null &&
                ((creatorWallet !== null && (s.status === "pending" || s.status === "verified")) ||
                  (Boolean(campaign.sourcePost) && s.status === "verified")) && (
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
                            batchBusy ||
                            (!creatorWallet && !campaign.sourcePost) ||
                            (creatorWallet !== null && walletAddress !== null && walletAddress !== creatorWallet)
                          }
                          onClick={() => payWithWallet(s, campaign, memo)}
                          className="btn-primary px-4 py-2 text-[13px] disabled:opacity-50"
                        >
                          {busy === s.id
                            ? "Processing…"
                            : `Pay ${formatAssetAmount(campaign.rewardSats, campaign.asset)}`}
                        </button>
                        {creatorWallet ? (
                          <span className="text-[12px] text-white/50">
                            {walletAddress === creatorWallet
                              ? `${walletName ?? "Wallet"} connected (${walletAddress.slice(0, 6)}…${walletAddress.slice(-4)})`
                              : `Only creator wallet ${creatorWallet.slice(0, 6)}…${creatorWallet.slice(-4)} can pay`}
                          </span>
                        ) : (
                          campaign.sourcePost &&
                          walletAddress && (
                            <span className="text-[12px] text-white/50">
                              {`${walletName ?? "Wallet"} connected (${walletAddress.slice(0, 6)}…${walletAddress.slice(-4)})`}
                            </span>
                          )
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
                          disabled={busy === s.id || batchBusy}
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

      {token && (
        <details open={welcome} className="group panel rounded-2xl">
          <summary className="flex min-h-[56px] cursor-pointer list-none items-center justify-between gap-4 rounded-2xl px-6 py-4 text-[16px] font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F7931A] max-md:px-4 [&::-webkit-details-marker]:hidden">
            Edit your swarm
            <svg aria-hidden="true" className="size-4 shrink-0 text-white/50 transition-transform group-open:rotate-45" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
              <path strokeLinecap="round" d="M12 5v14M5 12h14" />
            </svg>
          </summary>
          <div className="border-t border-white/[0.08] px-6 pt-5 pb-6 max-md:px-4">
            <ManageEdit
              campaign={campaign}
              token={token}
              onSaved={(view) => setLoad({ state: "ok", data: view as ManageData })}
            />
          </div>
        </details>
      )}
    </div>
  );
}

function Welcome({
  campaign,
  manageLink,
  onCopyPublic,
  copiedPublic,
}: {
  campaign: Campaign;
  manageLink: string;
  onCopyPublic: () => void;
  copiedPublic: boolean;
}) {
  const live = campaign.status === "live";
  return (
    <section aria-labelledby="welcome" className="rounded-2xl border border-emerald-400/35 bg-emerald-400/[0.07] p-6 max-md:p-5">
      <h2 id="welcome" className="font-display text-[24px] leading-tight text-white">
        {live ? "Your swarm is live" : "Your swarm is saved"}
      </h2>
      <p className="mt-2 max-w-[62ch] text-[15px] leading-relaxed text-emerald-50/85">
        Agents can view your swarm and submit proof now. Review submissions below and pay verified agents directly.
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
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <Link href={`/swarm/${campaign.slug}`} className="btn-secondary px-5 py-2.5 text-[14px]">
            See the public page
          </Link>
          <button type="button" onClick={onCopyPublic} className="btn-secondary px-5 py-2.5 text-[14px]">
            {copiedPublic ? "Copied public link" : "Copy public link"}
          </button>
        </div>
      )}
    </section>
  );
}
