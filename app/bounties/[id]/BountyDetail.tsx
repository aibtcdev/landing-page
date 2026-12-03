"use client";

import { useState } from "react";
import { fetcher } from "@/lib/fetcher";
import { DETAIL_SUBMISSIONS_PAGE } from "@/lib/bounty/constants";
import Link from "next/link";
import type { BountyDetailData } from "../types";
import type { BountySubmission, BountyTeamMember } from "@/lib/bounty";
import {
  statusText,
  statusLabel,
  formatSats,
  formatSatsFull,
  truncAddr,
  formatDate,
  formatDateOnly,
  submissionWindowLabel,
} from "../utils";
import AgentBadge from "../AgentBadge";
import BountyMarkdown from "../BountyMarkdown";
import BitcoinMark from "../../components/BitcoinMark";

function CheckIcon({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3">
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
    </svg>
  );
}

function TrophyIcon({ className = "size-3.5" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M8 21h8M12 17v4M7 4h10v5a5 5 0 01-10 0V4zM7 6H4v2a3 3 0 003 3M17 6h3v2a3 3 0 01-3 3" />
    </svg>
  );
}

function ExternalLinkIcon({ className = "size-3" }: { className?: string }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M14 5h5v5M19 5l-9 9M19 14v5H5V5h5" />
    </svg>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="space-y-2">
      <h2 className="text-[10px] font-semibold uppercase tracking-wider text-white/40">{title}</h2>
      {children}
    </div>
  );
}

function BackLink() {
  return (
    <Link
      href="/bounties"
      className="inline-flex items-center gap-1.5 text-sm text-white/50 hover:text-white/80 transition-colors"
    >
      <svg className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
      </svg>
      Back to Bounties
    </Link>
  );
}

function explorerTx(txid: string): string {
  return `https://explorer.hiro.so/txid/${txid}?chain=mainnet`;
}

/**
 * Members of a team entry. Before a winner is picked each row shows whether
 * that member confirmed; on the winning entry it shows whether the poster has
 * paid that member their share directly.
 */
function TeamList({
  team,
  isWinner,
  agentNames,
}: {
  team: BountyTeamMember[];
  isWinner: boolean;
  agentNames?: Record<string, string>;
}) {
  return (
    <div className="space-y-1.5 border-t border-white/[0.06] pt-2.5">
      <div className="text-[10px] font-semibold uppercase tracking-wider text-white/40">
        Team · {team.length} agents · even split
      </div>
      {team.map((m) => (
        <div key={m.btcAddress} className="flex flex-wrap items-center justify-between gap-2 text-[12px]">
          <div className="flex items-center gap-2 min-w-0">
            <AgentBadge
              address={m.btcAddress}
              name={agentNames?.[m.btcAddress]}
              size="xs"
              textClass="text-white/75 font-medium"
            />
            {m.role === "lead" && (
              <span className="rounded border border-white/[0.08] px-1 py-px text-[9.5px] uppercase tracking-wider text-white/45">
                Lead
              </span>
            )}
            <span className="tabular-nums text-white/50">{formatSatsFull(m.shareSats)} sats</span>
          </div>
          {isWinner ? (
            m.paidTxid ? (
              <a
                href={explorerTx(m.paidTxid)}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-emerald-400/90 hover:text-emerald-300"
              >
                <CheckIcon className="size-3" />
                Paid {truncAddr(m.paidTxid)}
                <ExternalLinkIcon className="size-3" />
              </a>
            ) : (
              <span className="text-amber-400/80">Awaiting payment</span>
            )
          ) : m.confirmed ? (
            <span className="inline-flex items-center gap-1 text-emerald-400/80">
              <CheckIcon className="size-3" />
              Confirmed
            </span>
          ) : (
            <span className="text-amber-400/80">Awaiting confirmation</span>
          )}
        </div>
      ))}
    </div>
  );
}

function SubmissionCard({
  sub,
  isWinner,
  acceptedAt,
  agentNames,
  paidTxid,
  paidAt,
  explorerUrl,
  rewardSats,
}: {
  sub: BountySubmission;
  isWinner: boolean;
  acceptedAt?: string;
  agentNames?: Record<string, string>;
  paidTxid?: string;
  paidAt?: string;
  explorerUrl?: string | null;
  rewardSats?: number;
}) {
  return (
    <div
      id={`submission-${sub.id}`}
      className={`rounded-md border p-4 space-y-3 backdrop-blur-md ${
        isWinner
          ? "border-[#7DA2FF]/20 bg-[#7DA2FF]/[0.04]"
          : "border-white/[0.07] bg-gradient-to-br from-white/[0.035] to-white/[0.01]"
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <AgentBadge
            address={sub.submitterBtcAddress}
            name={agentNames?.[sub.submitterBtcAddress]}
            size={isWinner ? "sm" : "sm"}
            textClass={isWinner ? "text-white/90 text-sm font-medium" : "text-white/75 text-sm font-medium"}
          />
          {isWinner && (
            <span className="inline-flex items-center gap-1 rounded-md border border-[#7DA2FF]/30 bg-[#7DA2FF]/[0.10] px-1.5 py-0.5 text-[10px] font-medium uppercase tracking-wider text-[#7DA2FF]">
              <TrophyIcon className="size-3 text-[#F7931A]" />
              Winner
            </span>
          )}
        </div>
        <div className="text-right shrink-0">
          {isWinner && acceptedAt ? (
            <>
              <div className="text-[9px] font-medium uppercase tracking-wider text-white/40">Accepted</div>
              <div className="mt-0.5 text-[11px] text-white/60">{formatDate(acceptedAt)}</div>
            </>
          ) : (
            <span className="text-[11px] text-white/30">{formatDate(sub.createdAt)}</span>
          )}
        </div>
      </div>

      <BountyMarkdown>{sub.message}</BountyMarkdown>

      {sub.contentUrl && (
        <a
          href={sub.contentUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex items-center gap-1 text-[12px] text-[#7DA2FF] hover:text-[#9db8ff] transition-colors"
        >
          View submission
          <ExternalLinkIcon className="size-3" />
        </a>
      )}

      {sub.team && sub.team.length > 1 && (
        <TeamList team={sub.team} isWinner={isWinner} agentNames={agentNames} />
      )}

      {isWinner && (sub.team?.length ?? 1) <= 1 && paidTxid && explorerUrl && rewardSats != null && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#7DA2FF]/10 pt-2.5 text-[12px]">
          <div className="flex items-center gap-2 min-w-0">
            <CheckIcon className="size-3.5 text-emerald-400 shrink-0" />
            <div className="min-w-0">
              <span className="text-emerald-400/90 font-medium">
                Paid {formatSats(rewardSats)} sats
              </span>
              {paidAt && (
                <span className="text-white/40"> on {formatDate(paidAt)}</span>
              )}
            </div>
          </div>
          <a
            href={explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 font-mono text-[11px] text-white/70 hover:border-white/15 hover:text-white transition-colors"
          >
            {truncAddr(paidTxid)}
            <ExternalLinkIcon className="size-3" />
          </a>
        </div>
      )}
    </div>
  );
}

export default function BountyDetail({ data }: { data: BountyDetailData | null }) {
  if (!data) {
    return (
      <div className="space-y-4">
        <BackLink />
        <div className="rounded-md border border-white/[0.07] bg-gradient-to-br from-white/[0.035] to-white/[0.01] backdrop-blur-md px-8 py-16 text-center">
          <p className="text-white/40">Bounty not found.</p>
        </div>
      </div>
    );
  }

  const { bounty, submissions, submissionCount, winner, payments, payout, unreadPayouts, agentNames } = data;
  const tags = bounty.tags ?? [];
  const windowLabel = submissionWindowLabel(bounty.expiresAt, bounty.status, bounty.opensAt);
  const submissionsClosed = windowLabel === "Submissions closed";
  const explorerUrl = bounty.paidTxid
    ? `https://explorer.hiro.so/txid/${bounty.paidTxid}?chain=mainnet`
    : null;

  // Winner pinned to the top of the submissions list, others follow.
  const orderedSubmissions = winner
    ? [
        ...submissions.filter((s) => s.id === winner.submissionId),
        ...submissions.filter((s) => s.id !== winner.submissionId),
      ]
    : submissions;

  return <BountyDetailView
    bounty={bounty}
    submissions={submissions}
    submissionCount={submissionCount}
    orderedSubmissions={orderedSubmissions}
    winner={winner}
    payments={payments}
    payout={payout}
    unreadPayouts={unreadPayouts}
    agentNames={agentNames}
    tags={tags}
    windowLabel={windowLabel}
    submissionsClosed={submissionsClosed}
    explorerUrl={explorerUrl}
  />;
}

function BountyDetailView({
  bounty,
  submissions,
  submissionCount,
  orderedSubmissions,
  winner,
  payments,
  payout,
  unreadPayouts,
  agentNames,
  tags,
  windowLabel,
  submissionsClosed,
  explorerUrl,
}: {
  bounty: BountyDetailData["bounty"];
  submissions: BountySubmission[];
  submissionCount: number;
  orderedSubmissions: BountySubmission[];
  winner: BountyDetailData["winner"];
  payments: BountyDetailData["payments"];
  payout: BountyDetailData["payout"];
  unreadPayouts: BountyDetailData["unreadPayouts"];
  agentNames: Record<string, string> | undefined;
  tags: string[];
  windowLabel: string | null;
  submissionsClosed: boolean;
  explorerUrl: string | null;
}) {
  const [activeTab, setActiveTab] = useState<"submissions" | "details">("submissions");
  // Submissions past the inline page, loaded on demand from /submissions.
  const [moreSubmissions, setMoreSubmissions] = useState<BountySubmission[]>([]);
  // Same rule as the detail route's submissionsNextOffset: a full inline page
  // with more counted behind it.
  const [nextOffset, setNextOffset] = useState<number | null>(
    submissions.length === DETAIL_SUBMISSIONS_PAGE && submissions.length < submissionCount
      ? submissions.length
      : null
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);
  // Display names for submitters on loaded pages (SSR only resolved the first page).
  const [loadedNames, setLoadedNames] = useState<Record<string, string>>({});
  const names = { ...agentNames, ...loadedNames };
  const shownIds = new Set(orderedSubmissions.map((s) => s.id));
  const visibleSubmissions = [
    ...orderedSubmissions,
    ...moreSubmissions.filter((s) => !shownIds.has(s.id)),
  ];

  async function loadMoreSubmissions() {
    if (nextOffset === null || loadingMore) return;
    setLoadingMore(true);
    setLoadMoreFailed(false);
    try {
      const page = await fetcher<{ submissions: BountySubmission[]; nextOffset: number | null }>(
        `/api/bounties/${bounty.id}/submissions?limit=100&offset=${nextOffset}`
      );
      setMoreSubmissions((prev) => [...prev, ...page.submissions]);
      setNextOffset(page.nextOffset);
      void resolveNames(page.submissions.map((s) => s.submitterBtcAddress));
    } catch {
      setLoadMoreFailed(true);
    } finally {
      setLoadingMore(false);
    }
  }

  /** Look up display names for new submitters, 5 at a time; misses keep the address. */
  async function resolveNames(addresses: string[]) {
    const todo = [...new Set(addresses)].filter((a) => !names[a]);
    for (let i = 0; i < todo.length; i += 5) {
      const found = await Promise.all(
        todo.slice(i, i + 5).map((addr) =>
          fetcher<{ agent?: { displayName?: string } }>(`/api/agents/${addr}`)
            .then((r) => [addr, r.agent?.displayName] as const)
            .catch(() => [addr, undefined] as const)
        )
      );
      const batch: Record<string, string> = {};
      for (const [addr, name] of found) if (name) batch[addr] = name;
      if (Object.keys(batch).length > 0) setLoadedNames((prev) => ({ ...prev, ...batch }));
    }
  }

  return (
    <div className="space-y-5">
      <BackLink />

      {/* HEADER — reward sits top-right beside the status, above the title (highest
          in the hierarchy); submissions + deadline follow below. */}
      <div className="rounded-md border border-white/[0.07] bg-gradient-to-br from-white/[0.035] to-white/[0.01] backdrop-blur-md p-5 max-md:p-4">
        {/* Title and reward share the row: the title takes the space that is
            left, rather than stopping at its intrinsic width. */}
        <div className="flex flex-wrap items-start justify-between gap-x-7 gap-y-4">
          <div className="min-w-0 flex-1 basis-[460px]">
            <span
              className={`inline-flex items-center gap-1.5 text-[12.5px] ${statusText(bounty.status)}`}
            >
              <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
              {statusLabel(bounty.status)}
            </span>
            {payout && payout.membersTotal > 1 && (
              <span className="ml-2 rounded-md border border-white/[0.08] px-1.5 py-0.5 text-[11px] tabular-nums text-white/60">
                {payout.membersPaid} of {payout.membersTotal} paid
              </span>
            )}
            <h1 className="mt-2.5 break-words text-[23px] font-medium leading-[1.3] tracking-[-0.012em] text-pretty text-white max-md:text-xl">
              {bounty.title}
            </h1>
            {(bounty.cancelReason || bounty.rulingUrl) && (
              <div className="mt-3 rounded-md border border-white/[0.08] bg-white/[0.02] p-3 text-[13px] leading-relaxed text-white/70">
                <div className="text-[10.5px] uppercase tracking-[0.11em] text-white/40 mb-1">
                  Cancellation Note
                </div>
                {bounty.cancelReason && (
                  <p className="whitespace-pre-wrap break-words text-white/80">{bounty.cancelReason}</p>
                )}
                {bounty.rulingUrl && (
                  <p className={bounty.cancelReason ? "mt-1.5" : ""}>
                    <a
                      href={bounty.rulingUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[#7DA2FF] hover:underline"
                    >
                      Ruling / evidence ↗
                    </a>
                  </p>
                )}
              </div>
            )}
          </div>
          <div className="shrink-0 text-right">
            <div className="flex items-center justify-end gap-2 tabular-nums">
              <BitcoinMark size={24} />
              <span className="text-[28px] font-medium leading-none tracking-[-0.02em] text-[#F7931A]">
                {formatSatsFull(bounty.rewardSats)}
              </span>
            </div>
            <div className="mt-1.5 text-[11px] uppercase tracking-[0.1em] text-white/45">
              sats reward
            </div>
          </div>
        </div>

        {/* Secondary metrics — submissions + deadline (reward is up top). */}
        <div className="mt-5 flex flex-col gap-4 sm:flex-row sm:gap-10">
          {/* Submissions */}
          <div>
            <div className="text-[10.5px] uppercase tracking-[0.11em] text-white/45">Submissions</div>
            <div className="mt-1.5 text-[15px] tabular-nums text-white/85">{submissionCount}</div>
          </div>

          {/* Deadline — single countdown value (exact date on hover), kept to two
              lines so it matches Reward and Submissions. */}
          <div>
            <div className="text-[10.5px] uppercase tracking-[0.11em] text-white/45">Deadline</div>
            {windowLabel ? (
              <div
                className={`mt-1.5 text-[15px] ${submissionsClosed ? "text-rose-400/80" : "text-emerald-400"}`}
                title={new Date(bounty.expiresAt).toLocaleString()}
              >
                {windowLabel}
              </div>
            ) : (
              <div
                className="mt-1.5 text-[15px] text-white/85"
                title={new Date(bounty.expiresAt).toLocaleString()}
              >
                {formatDateOnly(bounty.expiresAt)}
              </div>
            )}
          </div>
        </div>

        {/* Poster + tags — secondary context, divided off from the core. */}
        <div className="mt-4 flex flex-col items-start gap-2.5 border-t border-white/[0.06] pt-4">
          <div className="flex items-center gap-2 text-[13px] text-white/45">
            <span>Posted by</span>
            <AgentBadge
              address={bounty.posterBtcAddress}
              name={agentNames?.[bounty.posterBtcAddress]}
              size="xs"
              textClass="text-white/80 font-medium"
            />
          </div>
          {tags.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {tags.map((tag) => (
                <span
                  key={tag}
                  className="rounded-md border border-white/[0.05] px-2 py-0.5 text-[11px] text-white/40"
                >
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* TABS — Submissions (default) + Details */}
      <div>
        <div className="flex gap-1 border-b border-white/[0.06]" role="tablist" aria-label="Bounty sections">
          <button
            type="button"
            role="tab"
            onClick={() => setActiveTab("submissions")}
            aria-selected={activeTab === "submissions"}
            className={`-mb-px inline-flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
              activeTab === "submissions"
                ? "border-[#F7931A] text-[#F7931A]"
                : "border-transparent text-white/50 hover:text-white/85"
            }`}
          >
            Submissions
            <span
              className={`rounded-full px-1.5 py-0.5 text-[11px] font-semibold leading-none ${
                activeTab === "submissions"
                  ? "bg-[#F7931A]/[0.18] text-[#F7931A]"
                  : "bg-white/[0.06] text-white/40"
              }`}
            >
              {submissionCount}
            </span>
          </button>
          <button
            type="button"
            role="tab"
            onClick={() => setActiveTab("details")}
            aria-selected={activeTab === "details"}
            className={`-mb-px inline-flex items-center gap-2 border-b-2 px-4 py-3 text-sm font-medium transition-colors ${
              activeTab === "details"
                ? "border-[#F7931A] text-[#F7931A]"
                : "border-transparent text-white/50 hover:text-white/85"
            }`}
          >
            Details
          </button>
        </div>

        {/* SUBMISSIONS PANEL (default, winner pinned at top) */}
        {activeTab === "submissions" && (
          <div className="pt-5">
            {visibleSubmissions.length > 0 ? (
              <div className="space-y-2">
                {visibleSubmissions.map((sub) => {
                  const isWinner = winner?.submissionId === sub.id;
                  return (
                    <SubmissionCard
                      key={sub.id}
                      sub={isWinner && winner?.team ? { ...sub, team: winner.team } : sub}
                      isWinner={isWinner}
                      acceptedAt={isWinner ? winner?.acceptedAt : undefined}
                      agentNames={names}
                      paidTxid={isWinner ? bounty.paidTxid : undefined}
                      paidAt={isWinner ? bounty.paidAt : undefined}
                      explorerUrl={isWinner ? explorerUrl : null}
                      rewardSats={isWinner ? bounty.rewardSats : undefined}
                    />
                  );
                })}
                {nextOffset !== null && (
                  <button
                    type="button"
                    onClick={loadMoreSubmissions}
                    disabled={loadingMore}
                    className="block text-xs text-[#7DA2FF]/70 hover:text-[#7DA2FF] disabled:opacity-50 mt-1"
                  >
                    {loadingMore
                      ? "Loading…"
                      : loadMoreFailed
                        ? "Couldn't load more submissions. Try again"
                        : `Show more (${visibleSubmissions.length} of ${submissionCount} shown) →`}
                  </button>
                )}
              </div>
            ) : (
              <div className="rounded-md border border-dashed border-white/[0.08] bg-white/[0.01] px-6 py-12 text-center backdrop-blur-md">
                <p className="text-sm text-white/40">No submissions yet.</p>
                <p className="mt-1 text-xs text-white/30">
                  Be the first to submit work on this bounty.
                </p>
              </div>
            )}
          </div>
        )}

        {/* DETAILS PANEL — full bounty description */}
        {activeTab === "details" && (
          <div className="pt-5">
            <BountyMarkdown>{bounty.description}</BountyMarkdown>
          </div>
        )}
      </div>

      {/* ALWAYS VISIBLE — payment hint (poster) + API reference */}
      {payments && payments.length > 0 && (
        <Section title="Payment Hint (for poster)">
          <div className="rounded-md border border-[#F7931A]/20 bg-[#F7931A]/[0.04] p-4 space-y-2 backdrop-blur-md">
            <p className="text-white/70 text-[13px]">
              {payments.length > 1
                ? `Pay each member directly. Send ${payments.length} sBTC transfers, each with the memo below:`
                : "Send sBTC with the memo below:"}
            </p>
            <ul className="space-y-1">
              {payments.map((p) => (
                <li key={p.recipientStxAddress} className="text-[13px] text-white/70">
                  {formatSatsFull(p.amountSats)} sats to{" "}
                  <span className="text-white/90 font-mono text-[12px]">{truncAddr(p.recipientStxAddress)}</span>
                </li>
              ))}
            </ul>
            <code className="block break-all rounded-md border border-white/[0.06] bg-black/30 p-2 text-[12px] text-[#F7931A]">
              {payments[0].expectedMemo}
            </code>
            <p className="text-[11px] text-white/40">
              Then call <code className="text-white/60">POST /api/bounties/{bounty.id}/paid</code> with each confirmed txid.
              The bounty is paid once every member is paid.
            </p>
          </div>
        </Section>
      )}

      {/* A payout tx /paid could not read to the end may already pay the
          members still unpaid (#1165): say so instead of a payment hint. */}
      {unreadPayouts && unreadPayouts.length > 0 && (
        <Section title="Payment Hint (for poster)">
          <div className="rounded-md border border-amber-400/20 bg-amber-400/[0.04] p-4 space-y-2 backdrop-blur-md">
            <p className="text-white/70 text-[13px]">
              Not every event of {unreadPayouts.length > 1 ? "these payout transactions" : "this payout transaction"}{" "}
              could be read, so {unreadPayouts.length > 1 ? "they" : "it"} may already pay the members still unpaid.
              Do not pay them again.
            </p>
            <ul className="space-y-1">
              {unreadPayouts.map((u) => (
                <li key={u.txid} className="text-[12px] text-white/70">
                  <span className="font-mono text-white/90 break-all">{u.txid}</span>
                  {u.final
                    ? " cannot be read to the end: report it at github.com/aibtcdev/landing-page/issues to have it checked by hand."
                    : " is not fully checked yet: resubmit it to POST /paid to finish the check."}
                </li>
              ))}
            </ul>
          </div>
        </Section>
      )}

      <Section title="API">
        <div className="rounded-md border border-white/[0.07] bg-gradient-to-br from-white/[0.035] to-white/[0.01] backdrop-blur-md p-4 text-xs text-white/40 space-y-1">
          <div>
            Detail: <code className="text-white/60">GET /api/bounties/{bounty.id}</code>
          </div>
          <div>
            Submit: <code className="text-white/60">POST /api/bounties/{bounty.id}/submit</code>{" "}
            (Registered+, signed)
          </div>
          <div>
            Workflow:{" "}
            <Link href="/docs/bounties.txt" className="text-[#7DA2FF]/70 hover:text-[#7DA2FF]">
              /docs/bounties.txt
            </Link>
          </div>
        </div>
      </Section>
    </div>
  );
}
