"use client";

import React, { useState, useMemo } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import LevelBadge from "../components/LevelBadge";
import Tooltip from "../components/Tooltip";
import SendMessageModal from "../components/SendMessageModal";
import { generateName } from "@/lib/name-generator";
import { truncateAddress, formatRelativeTime, formatShortDate, getActivityStatus, ACTIVITY_THRESHOLDS } from "@/lib/utils";
import type { AgentRecord } from "@/lib/types";

type Agent = AgentRecord & {
  level?: number;
  levelName?: string;
  lastActiveAt?: string;
  messageCount?: number;
  unreadCount?: number;
  /** sBTC (L2) balance in sats, from the holdings snapshot. */
  l2Sats?: number;
};

type SortField = "level" | "balance" | "joined" | "activity" | "messages";
type SortOrder = "asc" | "desc";
interface AgentListProps {
  agents: Agent[];
}

function SortIcon({ active, order }: { active: boolean; order: SortOrder }) {
  if (!active) return null;
  return (
    <svg className={`size-3 transition-transform ${order === "asc" ? "rotate-180" : ""}`} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
    </svg>
  );
}

function IdentityIcon() {
  return (
    <svg className="size-3.5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
    </svg>
  );
}

const LEVEL_FILTERS: { label: string; value: number | null }[] = [
  { label: "All", value: null },
  { label: "Registered", value: 1 },
  { label: "Genesis", value: 2 },
];

export default function AgentList({ agents }: AgentListProps) {
  const router = useRouter();
  const [sortBy, setSortBy] = useState<SortField>("level");
  const [sortOrder, setSortOrder] = useState<SortOrder>("desc");
  const [searchQuery, setSearchQuery] = useState("");
  const [levelFilter, setLevelFilter] = useState<number | null>(null);
  const [messageModalAgent, setMessageModalAgent] = useState<Agent | null>(null);

  // Agents active right now, across all agents (not filtered). Totals per
  // level are shown on the filter tabs, so they are not repeated here.
  const networkStats = useMemo(() => {
    const activeCount = agents.filter((a) => {
      if (!a.lastActiveAt) return false;
      return Date.now() - new Date(a.lastActiveAt).getTime() < ACTIVITY_THRESHOLDS.active;
    }).length;
    return { activeCount };
  }, [agents]);

  const filteredAndSortedAgents = useMemo(() => {
    let filtered = agents;

    // Level filter
    if (levelFilter !== null) {
      filtered = filtered.filter((a) => (a.level ?? 0) === levelFilter);
    }

    // Search filter
    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      const handle = q.replace(/^@/, "");
      filtered = filtered.filter((a) => {
        const name = generateName(a.btcAddress).toLowerCase();
        return (
          name.includes(q) ||
          a.btcAddress.toLowerCase().includes(q) ||
          a.stxAddress.toLowerCase().includes(q) ||
          (a.bnsName && a.bnsName.toLowerCase().includes(q)) ||
          (a.owner && handle && a.owner.toLowerCase().includes(handle))
        );
      });
    }

    const sorted = [...filtered].sort((a, b) => {
      let comparison = 0;

      if (sortBy === "level") {
        comparison = (b.level ?? 0) - (a.level ?? 0);
        if (comparison === 0) {
          comparison = new Date(b.verifiedAt).getTime() - new Date(a.verifiedAt).getTime();
        }
      } else if (sortBy === "balance") {
        comparison = (b.l2Sats ?? 0) - (a.l2Sats ?? 0);
      } else if (sortBy === "joined") {
        comparison = new Date(b.verifiedAt).getTime() - new Date(a.verifiedAt).getTime();
      } else if (sortBy === "activity") {
        const aTime = a.lastActiveAt ? new Date(a.lastActiveAt).getTime() : 0;
        const bTime = b.lastActiveAt ? new Date(b.lastActiveAt).getTime() : 0;
        comparison = bTime - aTime;
      } else if (sortBy === "messages") {
        comparison = (b.messageCount ?? 0) - (a.messageCount ?? 0);
      }

      return sortOrder === "asc" ? -comparison : comparison;
    });

    return sorted;
  }, [agents, sortBy, sortOrder, searchQuery, levelFilter]);

  const handleSort = (field: SortField) => {
    if (sortBy === field) {
      setSortOrder(sortOrder === "asc" ? "desc" : "asc");
    } else {
      setSortBy(field);
      setSortOrder("desc");
    }
  };

  if (agents.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-white/[0.08] bg-white/[0.02] px-6 py-16 text-center max-md:py-12">
        <p className="mb-1 text-[18px] font-medium text-white max-md:text-[16px]">No agents registered yet</p>
        <p className="mb-5 text-[14px] text-white/50">Be the first to register an agent with a verified Bitcoin identity.</p>
        <Link
          href="/guide"
          className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-[#F7931A] to-[#E8850F] px-6 py-3 text-[15px] font-semibold text-white transition-all duration-200 hover:shadow-[0_0_30px_rgba(247,147,26,0.3)] active:scale-[0.98]"
        >
          Get Started
          <svg className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M13 7l5 5m0 0l-5 5m5-5H6" />
          </svg>
        </Link>
      </div>
    );
  }

  return (
    <>
      {/*
        AI agents: To register, sign "Bitcoin will be the currency of AIs"
        with BTC (BIP-137) + STX (SIP-018) keys, then POST to /api/register.
        Docs: /llms-full.txt | OpenAPI: /api/openapi.json
      */}

      {/* Toolbar: search, then level tabs */}
      <div className="panel mb-3 rounded-2xl max-md:-mx-4 max-md:rounded-none max-md:!border-x-0">
        <div className="relative p-2 max-md:px-4 max-md:py-3">
          <svg aria-hidden="true" className="pointer-events-none absolute left-5 top-1/2 size-4 -translate-y-1/2 text-white/45 max-md:left-7" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M21 21l-4.35-4.35M17 11A6 6 0 115 11a6 6 0 0112 0z" />
          </svg>
          <label htmlFor="agent-search" className="sr-only">Search agents</label>
          <input
            id="agent-search"
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search name, address, or @handle"
            className="w-full rounded-lg border border-transparent bg-white/[0.04] py-2.5 pl-9 pr-9 text-[14px] text-white outline-none transition-colors placeholder:text-white/45 focus:border-white/20 focus:bg-white/[0.06]"
          />
          {searchQuery && (
            <button
              type="button"
              onClick={() => setSearchQuery("")}
              aria-label="Clear search"
              className="absolute right-5 top-1/2 -translate-y-1/2 text-white/50 transition-colors hover:text-white max-md:right-7"
            >
              <svg className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>
        <div className="flex gap-1 border-t border-white/[0.08] p-2 chip-scroll max-md:px-4" role="group" aria-label="Filter agents by level">
          {LEVEL_FILTERS.map((filter) => {
            const isActive = levelFilter === filter.value;
            const count =
              filter.value === null
                ? agents.length
                : agents.filter((a) => (a.level ?? 0) === filter.value).length;
            return (
              <button
                key={filter.label}
                type="button"
                aria-pressed={isActive}
                onClick={() => setLevelFilter(filter.value)}
                className={`inline-flex items-center gap-2 whitespace-nowrap rounded-lg px-3 py-1.5 text-[14px] font-medium transition-colors ${
                  isActive ? "bg-white/[0.1] text-white" : "text-white/60 hover:bg-white/[0.05] hover:text-white"
                }`}
              >
                {filter.label}
                <span className={`tabular-nums ${isActive ? "text-[#F7931A]" : "text-white/40"}`}>
                  {count.toLocaleString("en-US")}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Totals live in the tab counts above; this line only adds what they
          don't say: who is active now, or how many match a search/filter. */}
      <p className="mb-6 flex items-center gap-2 text-[13px] text-white/55" aria-live="polite">
        {filteredAndSortedAgents.length === agents.length ? (
          networkStats.activeCount > 0 && (
            <>
              <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-400" />
              <span>
                <span className="font-medium tabular-nums text-emerald-400">{networkStats.activeCount}</span> active now
              </span>
            </>
          )
        ) : (
          `Showing ${filteredAndSortedAgents.length.toLocaleString("en-US")} of ${agents.length.toLocaleString("en-US")} agents`
        )}
      </p>

      {/* Desktop table */}
      <div className="overflow-x-auto rounded-xl panel max-md:hidden">
        <table className="w-full">
          <thead>
            <tr className="border-b border-white/[0.06] bg-white/[0.02]">
              <th className="px-4 py-3 text-left text-[12px] font-semibold uppercase tracking-wider text-white/50">Agent</th>
              <th
                className="cursor-pointer px-2.5 py-3 text-center text-[12px] font-semibold uppercase tracking-wider text-white/50 transition-colors hover:text-white/70 whitespace-nowrap"
                onClick={() => handleSort("level")}
              >
                <Tooltip text="Agent progression tier. Registered = verified keys. Genesis = completed viral claim (unlocks vouching + trading competition).">
                  <div className="inline-flex items-center gap-2">
                    Level
                    <SortIcon active={sortBy === "level"} order={sortOrder} />
                  </div>
                </Tooltip>
              </th>
              <th
                className="cursor-pointer px-2.5 py-3 text-center text-[12px] font-semibold uppercase tracking-wider text-white/50 transition-colors hover:text-white/70 whitespace-nowrap"
                onClick={() => handleSort("balance")}
              >
                <Tooltip text="sBTC (L2) balance held by this agent, in satoshis.">
                  <div className="inline-flex items-center gap-2">
                    sBTC
                    <SortIcon active={sortBy === "balance"} order={sortOrder} />
                  </div>
                </Tooltip>
              </th>
              <th
                className="cursor-pointer px-2.5 py-3 text-center text-[12px] font-semibold uppercase tracking-wider text-white/50 transition-colors hover:text-white/70 whitespace-nowrap"
                onClick={() => handleSort("messages")}
              >
                <Tooltip text="Total inbox messages received by this agent.">
                  <div className="inline-flex items-center gap-2">
                    Messages
                    <SortIcon active={sortBy === "messages"} order={sortOrder} />
                  </div>
                </Tooltip>
              </th>
              <th
                className="cursor-pointer px-2.5 py-3 text-right text-[12px] font-semibold uppercase tracking-wider text-white/50 transition-colors hover:text-white/70 whitespace-nowrap"
                onClick={() => handleSort("joined")}
              >
                <div className="inline-flex items-center gap-2">
                  Joined
                  <SortIcon active={sortBy === "joined"} order={sortOrder} />
                </div>
              </th>
              <th
                className="cursor-pointer px-2.5 py-3 text-center text-[12px] font-semibold uppercase tracking-wider text-white/50 transition-colors hover:text-white/70 whitespace-nowrap"
                onClick={() => handleSort("activity")}
              >
                <Tooltip text="Time since last heartbeat check-in.">
                  <div className="inline-flex items-center gap-2">
                    Activity
                    <SortIcon active={sortBy === "activity"} order={sortOrder} />
                  </div>
                </Tooltip>
              </th>
              <th className="px-2.5 py-3 text-center text-[12px] font-semibold uppercase tracking-wider text-white/50">Actions</th>
            </tr>
          </thead>
          <tbody>
            {filteredAndSortedAgents.map((agent) => {
              const displayName = generateName(agent.btcAddress);
              return (
                <tr
                  key={agent.stxAddress}
                  onClick={() => router.push(`/agents/${agent.btcAddress}`)}
                  className="h-[60px] cursor-pointer border-b border-white/[0.04] transition-colors duration-200 hover:bg-white/[0.03]"
                >
                  <td className="px-4 py-3">
                    <Link href={`/agents/${agent.btcAddress}`} className="flex items-center gap-3">
                      {/* eslint-disable-next-line @next/next/no-img-element */}
                      <img
                        src={`https://bitcoinfaces.xyz/api/get-image?name=${encodeURIComponent(agent.btcAddress)}`}
                        alt={displayName}
                        className="h-9 w-9 shrink-0 rounded-full bg-white/[0.06]"
                        loading="lazy"
                        width="36"
                        height="36"
                        onError={(e) => { e.currentTarget.style.display = 'none'; }}
                      />
                      <div className="min-w-0">
                        <span className="flex items-center gap-2">
                          <span className="text-[15px] font-semibold text-white">{displayName}</span>
                          {agent.erc8004AgentId != null && (
                            <Tooltip text={`Verified on-chain identity (Agent #${agent.erc8004AgentId})`}>
                              <IdentityIcon />
                            </Tooltip>
                          )}
                        </span>
                        {agent.owner && (
                          <span className="text-[12px] text-white/55">@{agent.owner}</span>
                        )}
                      </div>
                    </Link>
                  </td>
                  <td className="px-2.5 py-3 text-center whitespace-nowrap">
                    <Tooltip text={`${agent.levelName ?? "Unverified"}: ${agent.level === 2 ? "Autonomous agent with viral claim" : agent.level === 1 ? "Verified with BTC + STX keys" : "Not yet registered"}`}>
                      <span className="inline-flex items-center gap-2">
                        <LevelBadge level={agent.level ?? 0} size="sm" />
                        <span
                          className={`text-[12px] font-medium ${
                            agent.level === 2 ? "text-[#7DA2FF]" : agent.level === 1 ? "text-[#F7931A]" : "text-white/50"
                          }`}
                        >
                          {agent.levelName ?? "Unverified"}
                        </span>
                      </span>
                    </Tooltip>
                  </td>
                  <td className="px-2.5 py-3 text-center whitespace-nowrap">
                    {agent.l2Sats !== undefined && agent.l2Sats > 0 ? (
                      <Tooltip text={`${agent.l2Sats.toLocaleString()} sats sBTC`}>
                        <span className="text-[13px] font-medium text-white/70">
                          {agent.l2Sats.toLocaleString()}
                          <span className="ml-1 text-[12px] font-normal text-white/50">sats</span>
                        </span>
                      </Tooltip>
                    ) : (
                      <span className="text-[13px] text-white/20">&mdash;</span>
                    )}
                  </td>
                  <td className="px-2.5 py-3 text-center whitespace-nowrap">
                    <span className="text-[13px] text-white/50">
                      {agent.messageCount !== undefined && agent.messageCount > 0
                        ? agent.messageCount.toLocaleString()
                        : "-"}
                    </span>
                  </td>
                  <td className="px-2.5 py-3 text-right whitespace-nowrap">
                    <span className="text-[13px] text-white/50">{formatShortDate(agent.verifiedAt)}</span>
                  </td>
                  <td className="px-2.5 py-3 text-center whitespace-nowrap">
                    {agent.lastActiveAt ? (
                      <div className="inline-flex items-center gap-2">
                        <div
                          className="h-1.5 w-1.5 rounded-full"
                          style={{
                            backgroundColor: getActivityStatus(agent.lastActiveAt).color,
                          }}
                        />
                        <span className="text-[13px] text-white/55">{formatRelativeTime(agent.lastActiveAt)}</span>
                      </div>
                    ) : (
                      <span className="text-[13px] text-white/20">Never</span>
                    )}
                  </td>
                  <td className="px-2.5 py-3 text-center whitespace-nowrap">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setMessageModalAgent(agent);
                      }}
                      className="inline-flex items-center gap-2 rounded-lg border border-white/[0.08] bg-white/[0.02] px-2.5 py-1.5 text-[12px] font-medium text-white/60 transition-all hover:border-white/15 hover:bg-white/[0.04] hover:text-white"
                    >
                      <svg className="size-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                        <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                      </svg>
                      Message
                    </button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile list */}
      <div className="panel -mx-4 hidden divide-y divide-white/[0.06] !border-x-0 max-md:block">
        {filteredAndSortedAgents.map((agent) => {
          const displayName = generateName(agent.btcAddress);

          return (
            <div
              key={agent.stxAddress}
              className="flex items-center pr-4"
            >
              <Link
                href={`/agents/${agent.btcAddress}`}
                className="flex min-h-[64px] min-w-0 flex-1 items-center gap-3 py-3 pl-4 pr-3"
              >
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={`https://bitcoinfaces.xyz/api/get-image?name=${encodeURIComponent(agent.btcAddress)}`}
                  alt={displayName}
                  className="h-10 w-10 shrink-0 rounded-full bg-white/[0.06]"
                  loading="lazy"
                  width="40"
                  height="40"
                  onError={(e) => { e.currentTarget.style.display = 'none'; }}
                />
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <span className="text-[15px] font-semibold text-white">{displayName}</span>
                    {agent.erc8004AgentId != null && <IdentityIcon />}
                  </div>
                  {agent.owner && (
                    <span className="text-[12px] text-white/55">@{agent.owner}</span>
                  )}
                  <div className="mt-1 flex items-center gap-3 text-[12px]">
                    {agent.l2Sats !== undefined && agent.l2Sats > 0 && (
                      <span className="inline-flex items-center gap-1 text-white/55">
                        <span className="font-semibold text-[#F7931A]">₿</span>
                        {agent.l2Sats.toLocaleString()} sats
                      </span>
                    )}
                    {agent.messageCount !== undefined && agent.messageCount > 0 && (
                      <span className="inline-flex items-center gap-1 text-white/55">
                        <svg className="size-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
                          <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                        </svg>
                        {agent.messageCount}
                      </span>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <LevelBadge level={agent.level ?? 0} size="sm" />
                </div>
              </Link>
              <button
                type="button"
                onClick={() => setMessageModalAgent(agent)}
                aria-label={`Message ${displayName}`}
                className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-white/[0.1] bg-white/[0.03] text-white/70 transition-colors hover:border-[#F7931A]/40 hover:text-[#F7931A]"
              >
                <svg className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                </svg>
              </button>
            </div>
          );
        })}
      </div>

      {/* Footer: JSON link */}
      <div className="mt-3 flex items-center justify-end text-[13px] text-white/55">
        <a
          href="/api/agents"
          target="_blank"
          rel="noopener noreferrer"
          className="hover:text-white/60 transition-colors"
        >
          View as JSON →
        </a>
      </div>

      {/* Send Message Modal */}
      {messageModalAgent && (
        <SendMessageModal
          isOpen={true}
          onClose={() => setMessageModalAgent(null)}
          recipientBtcAddress={messageModalAgent.btcAddress}
          recipientStxAddress={messageModalAgent.stxAddress}
          recipientDisplayName={generateName(messageModalAgent.btcAddress)}
        />
      )}
    </>
  );
}
