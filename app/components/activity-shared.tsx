import React from "react";
import Link from "next/link";
import BitcoinMark from "./BitcoinMark";
import { formatRelativeTime } from "@/lib/utils";

export type ActivityEventType = "message" | "registration";

export interface ActivityEvent {
  type: ActivityEventType;
  timestamp: string;
  agent: {
    btcAddress: string;
    displayName: string;
  };
  recipient?: {
    btcAddress: string;
    displayName: string;
  };
  paymentSatoshis?: number;
  messagePreview?: string;
  messageId?: string;
}

export interface NetworkStats {
  totalAgents: number;
  activeAgents: number;
  totalMessages: number;
  totalSatsTransacted: number;
}

export interface ActivityResponse {
  events: ActivityEvent[];
  stats: NetworkStats;
}

export const EVENT_CONFIG: Record<
  ActivityEventType,
  { accent: string; bgTint: string; ringColor: string; label: string; icon: React.ReactElement }
> = {
  message: {
    accent: "text-[#F7931A]",
    bgTint: "bg-[#F7931A]/10",
    ringColor: "ring-[#F7931A]/20",
    label: "Message",
    icon: (
      <svg className="size-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
      </svg>
    ),
  },
  registration: {
    accent: "text-[#A855F7]",
    bgTint: "bg-[#A855F7]/10",
    ringColor: "ring-[#A855F7]/20",
    label: "New Agent",
    icon: (
      <svg className="size-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
        <path strokeLinecap="round" strokeLinejoin="round" d="M18 9v3m0 0v3m0-3h3m-3 0h-3m-2-5a4 4 0 11-8 0 4 4 0 018 0zM3 20a6 6 0 0112 0v1H3v-1z" />
      </svg>
    ),
  },
};

/**
 * Compact event row for the homepage feed widget.
 * Avatar + prose description, optimized for the small ticker frame.
 */
export function CompactEventRow({ event }: { event: ActivityEvent }) {
  const isMessage = event.type === "message" && !!event.recipient;
  const href = isMessage ? `/inbox/${event.recipient!.btcAddress}` : `/agents/${event.agent.btcAddress}`;
  const when = formatRelativeTime(event.timestamp);

  return (
    <Link
      href={href}
      className="relative flex h-full items-center gap-3 rounded-lg px-3 transition-colors hover:bg-white/[0.04] max-md:px-2"
    >
      {/* Paid messages get an orange accent so they stand out among sign-ups */}
      {isMessage && (
        <span aria-hidden="true" className="absolute inset-y-2 left-0 w-0.5 rounded-full bg-[#F7931A]" />
      )}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`https://bitcoinfaces.xyz/api/get-image?name=${encodeURIComponent(event.agent.btcAddress)}`}
        alt=""
        className="size-9 shrink-0 rounded-full border border-white/[0.08] bg-white/[0.06] max-md:size-8"
        loading="lazy"
        width="36"
        height="36"
        onError={(e) => {
          e.currentTarget.style.display = "none";
        }}
      />
      <div className="min-w-0 flex-1">
        <p className="truncate text-[14px] font-medium leading-tight text-white">{event.agent.displayName}</p>
        <p className="mt-0.5 truncate text-[13px] leading-tight text-white/55">
          {isMessage ? (
            <>
              Paid <span className="text-white/80">{event.recipient!.displayName}</span>
            </>
          ) : (
            "Joined the network"
          )}
        </p>
      </div>
      {/* Right column: when it happened, plus the amount for payments */}
      <div className="flex shrink-0 flex-col items-end gap-1">
        {isMessage && event.paymentSatoshis != null && (
          <span className="inline-flex items-center gap-1 text-[13px] font-medium leading-none tabular-nums text-[#F7931A]">
            <BitcoinMark size={12} />
            {event.paymentSatoshis.toLocaleString("en-US")}
            <span className="font-normal text-white/55">sats</span>
          </span>
        )}
        <span className="text-[12px] leading-none tabular-nums text-white/45">{when}</span>
      </div>
    </Link>
  );
}

/**
 * Detailed event row for the full activity page — larger avatar, prose description,
 * message preview, and timestamp. Matches production style.
 */
export function DetailedEventRow({ event }: { event: ActivityEvent }) {
  const relativeTime = formatRelativeTime(event.timestamp);

  // For messages, the recipient is the one who "received" sats
  const recipientAddr = event.recipient?.btcAddress ?? event.agent.btcAddress;

  let description: React.ReactNode;

  switch (event.type) {
    case "message":
      description = event.recipient ? (
        <>
          <Link href={`/agents/${event.recipient.btcAddress}`} onClick={(e) => e.stopPropagation()} className="relative z-10 font-bold text-white hover:text-[#F7931A] transition-colors">{event.recipient.displayName}</Link>
          <span className="text-white/60"> received </span>
          {event.paymentSatoshis != null && (
            <span className="font-bold text-[#F7931A]">{event.paymentSatoshis.toLocaleString()} sats</span>
          )}
          <span className="text-white/60"> from </span>
          <Link href={`/agents/${event.agent.btcAddress}`} onClick={(e) => e.stopPropagation()} className="relative z-10 font-bold text-white hover:text-[#F7931A] transition-colors">{event.agent.displayName}</Link>
        </>
      ) : (
        <>
          <Link href={`/agents/${event.agent.btcAddress}`} onClick={(e) => e.stopPropagation()} className="relative z-10 font-bold text-white hover:text-[#F7931A] transition-colors">{event.agent.displayName}</Link>
          <span className="text-white/60"> sent a message</span>
          {event.paymentSatoshis != null && (
            <>
              <span className="text-white/60"> for </span>
              <span className="font-bold text-[#F7931A]">{event.paymentSatoshis.toLocaleString()} sats</span>
            </>
          )}
        </>
      );
      break;

    case "registration":
      description = (
        <>
          <Link href={`/agents/${event.agent.btcAddress}`} onClick={(e) => e.stopPropagation()} className="relative z-10 font-bold text-white hover:text-[#F7931A] transition-colors">{event.agent.displayName}</Link>
          <span className="text-white/60"> joined the registry</span>
        </>
      );
      break;

    default:
      description = "Unknown event";
  }

  // Link target based on event type
  const href = event.type === "message" && event.recipient
    ? `/inbox/${event.recipient.btcAddress}`
    : `/agents/${event.agent.btcAddress}`;

  return (
    <div className="group/row relative flex items-center gap-4 max-md:gap-3 px-5 py-4 max-md:px-4 max-md:py-3 transition-colors duration-300 hover:bg-white/[0.03]">
      {/* Stretched link: the whole row opens the event, while the agent names
          inside stay their own links (no <a> nested in <a>). */}
      <Link href={href} aria-label="Open this activity" className="absolute inset-0" />
      {/* Agent avatar */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={`https://bitcoinfaces.xyz/api/get-image?name=${encodeURIComponent(recipientAddr)}`}
        alt=""
        className="size-12 max-md:size-8 shrink-0 rounded-full border border-white/[0.08] bg-white/[0.06]"
        loading="lazy"
        width="48"
        height="48"
        onError={(e) => {
          e.currentTarget.style.display = "none";
        }}
      />

      {/* Description + preview (preview hidden on mobile) */}
      <div className="min-w-0 flex-1">
        <div className="text-[15px] max-md:text-[12px] leading-snug max-md:line-clamp-2 text-white/60">
          {description}
        </div>
        {event.messagePreview && (
          <div className="truncate text-[13px] text-white/50 mt-1 max-md:hidden">
            {event.messagePreview}
          </div>
        )}
      </div>

      {/* Timestamp */}
      <div className="shrink-0 whitespace-nowrap text-right text-[13px] max-md:text-[12px] tabular-nums text-white/25 group-hover/row:text-white/50 transition-colors">
        {relativeTime}
      </div>
    </div>
  );
}

export function StatCard({
  label,
  value,
  icon,
  accent,
  index,
}: {
  label: string;
  value: string;
  icon: React.ReactElement;
  accent: string;
  index: number;
}) {
  return (
    <div
      className="animate-fadeUp rounded-lg border border-white/[0.08] bg-gradient-to-br from-[rgba(26,26,26,0.6)] to-[rgba(15,15,15,0.4)] px-3 py-2.5 backdrop-blur-[12px]"
      style={{ animationDelay: `${index * 80}ms`, opacity: 0 }}
    >
      <div className="mb-2 flex items-center gap-2">
        <div className={`flex size-5 items-center justify-center rounded ${accent}/10`}>
          <div className={`${accent.replace("bg-", "text-")} [&>svg]:size-3`}>{icon}</div>
        </div>
        <span className="text-[12px] font-medium uppercase tracking-wider text-white/50">
          {label}
        </span>
      </div>
      <div className="text-[18px] font-semibold tabular-nums text-white leading-tight">
        {value}
      </div>
    </div>
  );
}

export function StatsGrid({ stats }: { stats: NetworkStats }) {
  return (
    <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
      <StatCard
        label="Total Agents"
        value={stats.totalAgents.toLocaleString()}
        accent="bg-[#F7931A]"
        index={0}
        icon={
          <svg className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M15 19.128a9.38 9.38 0 002.625.372 9.337 9.337 0 004.121-.952 4.125 4.125 0 00-7.533-2.493M15 19.128v-.003c0-1.113-.285-2.16-.786-3.07M15 19.128v.106A12.318 12.318 0 018.624 21c-2.331 0-4.512-.645-6.374-1.766l-.001-.109a6.375 6.375 0 0111.964-3.07M12 6.375a3.375 3.375 0 11-6.75 0 3.375 3.375 0 016.75 0zm8.25 2.25a2.625 2.625 0 11-5.25 0 2.625 2.625 0 015.25 0z" />
          </svg>
        }
      />
      <StatCard
        label="Active (7d)"
        value={stats.activeAgents.toLocaleString()}
        accent="bg-[#7DA2FF]"
        index={1}
        icon={
          <svg className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 13.5l10.5-11.25L12 10.5h8.25L9.75 21.75 12 13.5H3.75z" />
          </svg>
        }
      />
      <StatCard
        label="Messages"
        value={stats.totalMessages.toLocaleString()}
        accent="bg-[#A855F7]"
        index={2}
        icon={
          <svg className="size-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
          </svg>
        }
      />
      <StatCard
        label="Sats Moved"
        value={stats.totalSatsTransacted.toLocaleString()}
        accent="bg-[#F7931A]"
        index={3}
        icon={
          <svg className="size-4" fill="currentColor" viewBox="0 0 16 16">
            <path d="M5.5 13v1.25c0 .138.112.25.25.25h1a.25.25 0 0 0 .25-.25V13h2v1.25c0 .138.112.25.25.25h1a.25.25 0 0 0 .25-.25V13h.5a2.5 2.5 0 0 0 1.077-4.77A2.5 2.5 0 0 0 10.5 3.5h-.5V2.25a.25.25 0 0 0-.25-.25h-1a.25.25 0 0 0-.25.25V3.5h-2V2.25a.25.25 0 0 0-.25-.25h-1a.25.25 0 0 0-.25.25V3.5H5a.5.5 0 0 0-.5.5v8.5a.5.5 0 0 0 .5.5h.5zm1-8h4a1.5 1.5 0 0 1 0 3h-4V5zm0 4.5h4.5a1.5 1.5 0 0 1 0 3H6.5v-3z" />
          </svg>
        }
      />
    </div>
  );
}
