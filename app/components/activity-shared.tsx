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
