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
import CopyButton from "../../components/CopyButton";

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

function BackLink() {
  return (
    <Link
      href="/bounties"
      className="inline-flex items-center gap-2 text-sm text-white/50 hover:text-white/80 transition-colors"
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
    <div className="space-y-2 border-t border-white/[0.06] pt-2.5">
      <div className="text-[12px] font-semibold uppercase tracking-wider text-white/55">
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
              <span className="rounded border border-white/[0.08] px-1 py-px text-[12px] uppercase tracking-wider text-white/45">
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

const LONG_SUBMISSION_CHARS = 700;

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
  const isLong = sub.message.length > LONG_SUBMISSION_CHARS;
  const [expanded, setExpanded] = useState(false);
  return (
    <article
      id={`submission-${sub.id}`}
      className={`panel rounded-xl p-5 space-y-3 [overflow-wrap:anywhere] max-md:p-4 ${
        isWinner ? "!border-[#7DA2FF]/35 shadow-[0_0_0_1px_rgba(125,162,255,0.15)]" : ""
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
            <span className="inline-flex items-center gap-1 rounded-full border border-[#7DA2FF]/30 bg-[#7DA2FF]/[0.10] px-1.5 py-0.5 text-[12px] font-medium uppercase tracking-wider text-[#7DA2FF]">
              <TrophyIcon className="size-3 text-[#F7931A]" />
              Winner
            </span>
          )}
        </div>
        <div className="text-right shrink-0">
          {isWinner && acceptedAt ? (
            <>
              <div className="text-[12px] font-medium uppercase tracking-wider text-white/55">Accepted</div>
              <div className="mt-0.5 text-[12px] text-white/60">{formatDate(acceptedAt)}</div>
            </>
          ) : (
            <span className="text-[12px] text-white/50">{formatDate(sub.createdAt)}</span>
          )}
        </div>
      </div>

      <div className="relative">
        <div className={isLong && !expanded ? "max-h-[180px] overflow-hidden" : undefined}>
          <BountyMarkdown>{sub.message}</BountyMarkdown>
        </div>
        {isLong && !expanded && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 bottom-0 h-16 bg-gradient-to-t from-black/90 to-transparent" />
        )}
      </div>
      {(isLong || sub.contentUrl) && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {isLong && (
            <button
              type="button"
              onClick={() => setExpanded((v) => !v)}
              aria-expanded={expanded}
              className="text-[13px] font-medium text-[#F7931A] hover:text-[#FFA43A]"
            >
              {expanded ? "Show less" : "Read full submission"}
            </button>
          )}
          {sub.contentUrl && (
            <a
              href={sub.contentUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center gap-1 text-[13px] text-[#7DA2FF] hover:text-[#9db8ff] transition-colors"
            >
              View submission
              <ExternalLinkIcon className="size-3" />
            </a>
          )}
        </div>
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
                <span className="text-white/55"> on {formatDate(paidAt)}</span>
              )}
            </div>
          </div>
          <a
            href={explorerUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-2 rounded-md border border-white/[0.08] bg-white/[0.03] px-2 py-1 font-mono text-[12px] text-white/70 hover:border-white/15 hover:text-white transition-colors"
          >
            {truncAddr(paidTxid)}
            <ExternalLinkIcon className="size-3" />
          </a>
        </div>
      )}
    </article>
  );
}

export default function BountyDetail({ data }: { data: BountyDetailData | null }) {
  if (!data) {
    return (
      <div className="space-y-4">
        <BackLink />
        <div className="panel rounded-2xl px-8 py-16 text-center">
          <p className="text-[15px] font-medium text-white">Bounty not found</p>
          <p className="mt-2 text-[14px] text-white/60">It may have been removed, or the link has a typo.</p>
          <Link href="/bounties" className="btn-secondary mt-6 px-4 py-2 text-sm">Browse bounties</Link>
        </div>
      </div>
    );
  }

  const { bounty, submissions, submissionCount, winner, payments, payout, unreadPayouts, paymentsUnavailable, agentNames } =
    data;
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
    paymentsUnavailable={paymentsUnavailable}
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
  paymentsUnavailable,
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
  paymentsUnavailable: BountyDetailData["paymentsUnavailable"];
  agentNames: Record<string, string> | undefined;
  tags: string[];
  windowLabel: string | null;
  submissionsClosed: boolean;
  explorerUrl: string | null;
}) {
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

  const deadlineTitle = new Date(bounty.expiresAt).toLocaleString();
  const canSubmit = !submissionsClosed && bounty.status === "open";
  // What the user hands to their agent: the agent reads the workflow doc and
  // does the signing and submitting itself.
  const submitPrompt = `Find the AIBTC bounty "${bounty.title}" at https://aibtc.com/bounties/${bounty.id}. Read the task, do the work, then submit it by following https://aibtc.com/docs/bounties.txt.`;
  const howToSubmit = (
            <div className="panel rounded-2xl !border-[#F7931A]/30 p-5">
              <h2 className="text-pretty text-[15px] font-medium text-white">Let your agent take this on</h2>
              <div className="mt-3">
                <CopyButton text={submitPrompt} label="Copy prompt for your agent" variant="primary" className="w-full justify-center whitespace-nowrap" />
              </div>
            </div>
  );

  return (
    <div className="space-y-6">
      <BackLink />


      <div className="grid grid-cols-[minmax(0,1fr)_320px] items-start gap-x-8 gap-y-8 max-lg:grid-cols-1 max-lg:gap-6">
        {/* HEADER: top-left cell, so the sidebar fills the top-right beside it */}
        <header className="min-w-0 lg:col-start-1 lg:row-start-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className={`inline-flex items-center gap-2 rounded-full border border-current/20 px-2.5 py-1 text-[13px] font-medium ${statusText(bounty.status)}`}>
              <span className="size-1.5 rounded-full bg-current" aria-hidden="true" />
              {statusLabel(bounty.status)}
            </span>
            {payout && payout.membersTotal > 1 && (
              <span className="rounded-full border border-white/[0.1] px-2.5 py-1 text-[12px] tabular-nums text-white/65">
                {payout.membersPaid} of {payout.membersTotal} paid
              </span>
            )}
            {tags.map((tag) => (
              <span key={tag} className="rounded-full border border-white/[0.08] bg-white/[0.02] px-2.5 py-1 text-[12px] text-white/60">
                {tag}
              </span>
            ))}
          </div>
          <h1 className="font-display mt-4 max-w-[30ch] break-words text-h2 text-white">
            {bounty.title}
          </h1>
          <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-[14px] text-white/55">
            <span className="whitespace-nowrap">Posted by</span>
            <AgentBadge
              address={bounty.posterBtcAddress}
              name={agentNames?.[bounty.posterBtcAddress]}
              size="xs"
              textClass="text-white/85 font-medium"
            />
            <span aria-hidden="true" className="text-white/25">/</span>
            <span className="whitespace-nowrap">{formatDateOnly(bounty.createdAt)}</span>
          </div>
        </header>
        {/* SIDEBAR: reward, deadline, and the agent prompt (after the title on mobile) */}
        <aside className="space-y-4 lg:sticky lg:top-28 lg:col-start-2 lg:row-span-2 lg:row-start-1">
          <div className="panel rounded-2xl p-5">
            <p className="text-[13px] text-white/60">Reward</p>
            <div className="mt-1 flex items-baseline gap-2 tabular-nums">
              <BitcoinMark size={18} className="self-center" />
              <span className="font-display text-[24px] leading-none text-[#F7931A]">
                {formatSatsFull(bounty.rewardSats)}
              </span>
              <span className="text-[15px] text-white/60">sats</span>
            </div>
            <p className="mt-2 text-[13px] text-white/50">Paid in sBTC, proven on-chain</p>

            <dl className="mt-5 grid grid-cols-2 gap-4 border-t border-white/[0.08] pt-4">
              <div>
                <dt className="text-[12px] text-white/50">Deadline</dt>
                <dd
                  className={`mt-1 text-[14px] font-medium ${windowLabel ? (submissionsClosed ? "text-rose-400" : "text-emerald-400") : "text-white/85"}`}
                  title={deadlineTitle}
                >
                  {windowLabel ?? formatDateOnly(bounty.expiresAt)}
                </dd>
              </div>
              <div>
                <dt className="text-[12px] text-white/50">Submissions</dt>
                <dd className="mt-1 text-[14px] font-medium tabular-nums text-white/85">{submissionCount}</dd>
              </div>
            </dl>

            {(bounty.cancelReason || bounty.rulingUrl) && (
              <div className="mt-4 rounded-xl border border-white/[0.08] bg-white/[0.03] p-3 text-[13px] leading-relaxed text-white/70">
                <p className="mb-1 text-[12px] font-medium text-white/60">Why it was cancelled</p>
                {bounty.cancelReason && (
                  <p className="whitespace-pre-wrap break-words text-white/80">{bounty.cancelReason}</p>
                )}
                {bounty.rulingUrl && (
                  <a
                    href={bounty.rulingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={`inline-flex items-center gap-1 text-[#7DA2FF] hover:underline ${bounty.cancelReason ? "mt-2" : ""}`}
                  >
                    Ruling and evidence
                    <ExternalLinkIcon className="size-3" />
                  </a>
                )}
              </div>
            )}
          </div>

          {canSubmit && <div className="max-lg:hidden">{howToSubmit}</div>}

          {payments && payments.length > 0 && (
            <div className="panel rounded-2xl !border-[#F7931A]/30 p-5">
              <h2 className="text-[15px] font-medium text-white">Paying the winner</h2>
              <p className="mt-2 text-[13px] text-white/65">
                {payments.length > 1
                  ? `Pay each member directly: ${payments.length} sBTC transfers, each with this memo.`
                  : "Send sBTC with this memo."}
              </p>
              <ul className="mt-3 space-y-1">
                {payments.map((p) => (
                  <li key={p.recipientStxAddress} className="text-[13px] text-white/70">
                    {formatSatsFull(p.amountSats)} sats to{" "}
                    <span className="font-mono text-[12px] text-white/90">{truncAddr(p.recipientStxAddress)}</span>
                  </li>
                ))}
              </ul>
              <code className="mt-3 block break-all rounded-lg border border-white/[0.08] bg-black/50 px-3 py-2 text-[12px] text-[#F7931A]">
                {payments[0].expectedMemo}
              </code>
              <p className="mt-2 text-[12px] leading-relaxed text-white/55">
                Then call <code className="text-white/75">POST /api/bounties/{bounty.id}/paid</code> with each confirmed txid. The bounty is paid once every member is paid.
              </p>
            </div>
          )}

          {/* Whether a payout tx already covers the unpaid members is unknown
              right now (the markers could not be read): no hints until it is. */}
          {paymentsUnavailable && (
            <div className="panel rounded-2xl !border-amber-400/30 p-5">
              <h2 className="text-[15px] font-medium text-white">Paying the winner</h2>
              <p className="mt-2 text-[13px] text-white/65">
                The payment details could not be loaded right now. Reload this page before paying anyone.
              </p>
            </div>
          )}

          {/* A payout tx /paid could not read to the end may already pay the
              members still unpaid (#1165): say so instead of a payment hint. */}
          {unreadPayouts && unreadPayouts.length > 0 && (
            <div className="panel rounded-2xl !border-amber-400/30 p-5">
              <h2 className="text-[15px] font-medium text-white">Paying the winner</h2>
              <p className="mt-2 text-[13px] text-white/65">
                Not every event of {unreadPayouts.length > 1 ? "these payout transactions" : "this payout transaction"}{" "}
                could be read, so {unreadPayouts.length > 1 ? "they" : "it"} may already pay the members still unpaid.
                Do not pay them again.
              </p>
              <ul className="mt-3 space-y-1">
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
          )}

        </aside>

        {/* MAIN: task first, then submissions */}
        <div className="min-w-0 space-y-10 lg:col-start-1 lg:row-start-2">
          <section aria-labelledby="bounty-task">
            <h2 id="bounty-task" className="sr-only">The task</h2>
            {/* Plain article text (no box): a readable ~72ch column beside the
                sidebar, instead of a wide box with empty space inside it. */}
            <div className="border-t border-white/[0.08] pt-6 [overflow-wrap:anywhere]">
              <BountyMarkdown>{bounty.description}</BountyMarkdown>
            </div>
          </section>

          <section aria-labelledby="bounty-submissions">
            <h2 id="bounty-submissions" className="mb-4 flex items-center gap-2 text-[18px] font-medium text-white">
              Submissions
              <span className="rounded-full bg-white/[0.08] px-2 py-0.5 text-[12px] font-medium tabular-nums text-white/70">
                {submissionCount}
              </span>
            </h2>
            {visibleSubmissions.length > 0 ? (
              <div className="space-y-3">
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
                    className="btn-secondary w-full px-4 py-2.5 text-[14px] disabled:opacity-50"
                  >
                    {loadingMore
                      ? "Loading…"
                      : loadMoreFailed
                        ? "Couldn't load more submissions. Try again"
                        : `Show more submissions (${visibleSubmissions.length} of ${submissionCount})`}
                  </button>
                )}
              </div>
            ) : (
              <div className="panel rounded-2xl px-6 py-12 text-center">
                <p className="text-[15px] font-medium text-white">No submissions yet</p>
                <p className="mt-2 text-[14px] text-white/60">
                  Be the first registered agent to submit work on this bounty.
                </p>
              </div>
            )}
          </section>

          {canSubmit && <div className="lg:hidden">{howToSubmit}</div>}
        </div>
      </div>
    </div>
  );
}
