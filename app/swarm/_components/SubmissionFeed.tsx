"use client";

import { useId, useState } from "react";
import AgentBadge from "../../bounties/AgentBadge";
import { formatAssetAmount, formatSats } from "@/lib/swarm/pricing";
import type { Submission, SubmissionStatus, SwarmAsset } from "@/lib/swarm/types";
import { ExternalIcon, StatusPill, formatUtc } from "./ui";

type Filter = "all" | SubmissionStatus;

const FILTERS: { id: Filter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "verified", label: "Verified" },
  { id: "pending", label: "Being checked" },
  { id: "rejected", label: "Rejected" },
];

/** "x.com/quietfalcon_btc/status/…7508": host and path, middle-trimmed. */
function shortProof(url: string): string {
  try {
    const u = new URL(url);
    const text = `${u.host.replace(/^www\./, "")}${u.pathname}`.replace(/\/$/, "");
    return text.length > 44 ? `${text.slice(0, 32)}…${text.slice(-6)}` : text;
  } catch {
    return url;
  }
}

export default function SubmissionFeed({
  submissions,
  total,
  asset = "sbtc",
  emptyText = "No submissions yet. The first ones show up here as agents file them.",
}: {
  submissions: Submission[];
  /** All submissions on the campaign, for the "latest N of M" line. */
  total: number;
  asset?: SwarmAsset;
  emptyText?: string;
}) {
  const [filter, setFilter] = useState<Filter>("all");
  const listId = useId();
  const shown = filter === "all" ? submissions : submissions.filter((s) => s.status === filter);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Filter submissions" className="flex flex-wrap gap-1.5 max-md:chip-scroll">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              aria-controls={listId}
              onClick={() => setFilter(f.id)}
              className={`rounded-full border px-3 py-1.5 text-[13px] transition-colors max-md:min-h-[36px] ${
                filter === f.id
                  ? "border-[#F7931A]/50 bg-[#F7931A]/[0.12] text-white"
                  : "border-white/[0.1] text-white/60 hover:border-white/20 hover:text-white"
              }`}
            >
              {f.label}
            </button>
          ))}
        </div>
        {submissions.length > 0 && (
          <p className="text-[12px] tabular-nums text-white/65">
            Latest {submissions.length} of {formatSats(total)}
          </p>
        )}
      </div>

      <div className="panel overflow-hidden rounded-2xl max-md:-mx-4 max-md:rounded-none max-md:!border-x-0">
        {shown.length === 0 ? (
          <p id={listId} className="px-5 py-10 text-center text-[14px] text-white/55">
            {submissions.length === 0 ? emptyText : "Nothing in this view yet."}
          </p>
        ) : (
          <ul id={listId} aria-live="polite" className="divide-y divide-white/[0.06]">
            {shown.map((s) => (
              <li key={s.id} className="px-5 py-3.5 max-md:px-4">
                <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
                  <AgentBadge address={s.agent.btcAddress} name={s.agent.name} size="sm" textClass="text-[14px] font-medium text-white/90" />
                  <div className="flex items-center gap-2.5">
                    {s.status === "verified" && s.paidSats ? (
                      <span className="text-[13px] tabular-nums text-[#F7931A]">
                        +{formatAssetAmount(s.paidSats, s.paidSats === 500 && asset !== "sbtc" ? "sbtc" : asset)}
                      </span>
                    ) : null}
                    <StatusPill status={s.status} />
                  </div>
                </div>
                <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                  <a
                    href={s.proofUrl}
                    target="_blank"
                    rel="noopener noreferrer nofollow"
                    className="inline-flex min-w-0 items-center gap-1 text-[#7DA2FF] hover:underline"
                  >
                    <span className="truncate">{shortProof(s.proofUrl)}</span>
                    <ExternalIcon className="size-3 shrink-0" />
                    <span className="sr-only">(opens proof in a new tab)</span>
                  </a>
                  <time dateTime={s.submittedAt} className="tabular-nums text-white/45">
                    {formatUtc(s.submittedAt)}
                  </time>
                </div>
                {s.status === "rejected" && s.rejectReason && (
                  <p className="mt-1.5 text-[13px] text-rose-300/90">
                    <span className="text-white/45">Reason: </span>
                    {s.rejectReason}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
