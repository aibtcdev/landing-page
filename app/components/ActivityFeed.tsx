"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import useSWR from "swr";
import Link from "next/link";
import { swrKeys } from "@/lib/swr-keys";
import {
  type ActivityEvent,
  type ActivityResponse,
  CompactEventRow,
} from "./activity-shared";

// Matches the /api/activity browser cache (max-age=60); faster polls refetch the same response.
const POLL_MS = 60_000;

/**
 * Activity feed component for homepage.
 *
 * Accepts optional `initialData` from the server-rendered page for
 * zero-skeleton first paint. SWR uses it as fallbackData and revalidates
 * in the background every 30s.
 *
 * Displays:
 * - Recent event feed (messages, registrations)
 * - Paid messages stat bar that counts up to the real total
 *
 * The feed starts ~40 events behind the present and drips them in
 * chronologically. Once caught up, it waits for real new events via
 * SWR polling (30s). Stats count up from a starting point and converge
 * on the real API totals when the queue is exhausted.
 */
export default function ActivityFeed({
  initialData,
  maxVisible,
  title = "Live activity",
}: {
  initialData?: ActivityResponse;
  maxVisible?: number;
  title?: string;
}) {
  // dedupingInterval override: the global 15-min default would silently
  // block this poll. Cap dedupe at one tick so refreshInterval actually fires.
  const { data, error, isLoading: loading } = useSWR<ActivityResponse>(
    swrKeys.activity(),
    {
      refreshInterval: POLL_MS,
      dedupingInterval: POLL_MS,
      fallbackData: initialData,
    }
  );

  // Show fewer rows on mobile — hooks must be before early returns
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 767px)");
    setIsMobile(mq.matches);
    const handler = (e: MediaQueryListEvent) => setIsMobile(e.matches);
    mq.addEventListener("change", handler);
    return () => mq.removeEventListener("change", handler);
  }, []);

  if (loading) {
    return (
      <div className="space-y-3">
        {/* Events skeleton */}
        <div className="rounded-xl panel p-4">
          <div className="mb-4 h-4 w-32 animate-pulse rounded bg-white/[0.06]" />
          <div className="space-y-2">
            {Array.from({ length: 6 }).map((_, i) => (
              <div
                key={i}
                className="flex items-center gap-3 px-3 py-2"
              >
                <div className="size-8 animate-pulse rounded-full bg-white/[0.06]" />
                <div className="h-4 flex-1 animate-pulse rounded bg-white/[0.06]" />
              </div>
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="rounded-xl panel px-6 py-12 text-center">
        <svg className="mx-auto mb-3 size-8 text-white/20" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.5">
          <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
        </svg>
        <p className="text-[13px] text-white/55">Failed to load network activity</p>
      </div>
    );
  }

  const sourceEvents = data.events;

  if (sourceEvents.length === 0) {
    return (
      <div className="rounded-xl panel px-6 py-12 text-center">
        <p className="text-[13px] text-white/55">No activity yet. Be the first to register and send a message.</p>
      </div>
    );
  }

  const VISIBLE_COUNT = maxVisible
    ? Math.min(maxVisible, sourceEvents.length)
    : isMobile
      ? 4
      : Math.min(6, sourceEvents.length);

  return (
    <LiveFeed events={sourceEvents} visibleCount={VISIBLE_COUNT} title={title} />
  );
}

/** Composite key for deduplicating events */
function makeEventKey(e: ActivityEvent): string {
  return `${e.type}:${e.timestamp}:${e.agent.btcAddress}`;
}

/**
 * Queue-based live feed — starts far behind the present and drips events
 * in chronologically. After catching up, waits for genuinely new events
 * via SWR polling.
 */
function LiveFeed({
  events,
  visibleCount,
  title,
}: {
  events: ActivityEvent[];
  visibleCount: number;
  title: string;
}) {
  const uidRef = useRef(0);
  const queueRef = useRef<ActivityEvent[]>([]);
  const knownKeysRef = useRef<Set<string>>(new Set());
  const intervalRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [enteringUid, setEnteringUid] = useState<number | null>(null);

  // Initialize: fill visible rows from the oldest events, queue the rest
  const [items, setItems] = useState(() => {
    const chrono = [...events].reverse(); // oldest → newest
    const initial = chrono.slice(0, visibleCount);
    // Set inside the initializer and recomputed on each run, so it stays
    // correct when React calls the initializer twice (Strict Mode).
    queueRef.current = chrono.slice(visibleCount);
    knownKeysRef.current = new Set(events.map(makeEventKey));

    // Display newest-on-top within the initial batch
    return initial.reverse().map((event) => ({
      uid: uidRef.current++,
      event,
    }));
  });

  // Drip one event from the queue into the feed
  const drip = useCallback(() => {
    const next = queueRef.current.shift();
    if (!next) return;

    const newUid = uidRef.current++;
    setEnteringUid(newUid);
    setItems((prev) => [
      { uid: newUid, event: next },
      ...prev.slice(0, visibleCount),
    ]);
  }, [visibleCount]);

  // Start/restart the drip interval when there are queued items
  const ensureInterval = useCallback(() => {
    if (intervalRef.current) return;
    if (queueRef.current.length === 0) return;

    intervalRef.current = setInterval(() => {
      if (queueRef.current.length === 0) {
        clearInterval(intervalRef.current!);
        intervalRef.current = null;
        return;
      }
      drip();
    }, 2400);
  }, [drip]);

  // Start dripping on mount
  useEffect(() => {
    ensureInterval();
    return () => {
      if (intervalRef.current) {
        clearInterval(intervalRef.current);
        intervalRef.current = null;
      }
    };
  }, [ensureInterval]);

  // When SWR revalidates with new events, queue any we haven't seen
  useEffect(() => {
    for (const event of events) {
      const key = makeEventKey(event);
      if (!knownKeysRef.current.has(key)) {
        knownKeysRef.current.add(key);
        queueRef.current.push(event);
      }
    }
    if (queueRef.current.length > 0) ensureInterval();
  }, [events, ensureInterval]);

  // Clear entering animation after transition
  useEffect(() => {
    if (enteringUid !== null) {
      const t = setTimeout(() => setEnteringUid(null), 2300);
      return () => clearTimeout(t);
    }
  }, [enteringUid]);

  return (
    <div className="panel overflow-hidden rounded-2xl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-white/[0.08] px-5 py-3.5 max-md:px-4">
        <div className="flex items-center gap-2">
          <span className="relative flex size-2" aria-hidden="true">
            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-70" />
            <span className="relative inline-flex size-2 rounded-full bg-emerald-400" />
          </span>
          <span className="text-[14px] font-medium text-white">{title}</span>
        </div>

        {/* The panel itself is not a link (rows link to agents), so the
            way into the full feed is an explicit link here. */}
        <Link
          href="/activity"
          className="inline-flex items-center gap-1 text-[13px] font-medium text-white/60 transition-colors hover:text-white"
        >
          View all
          <svg aria-hidden="true" className="size-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </Link>
      </div>

      {/* Event list — absolute positioned for smooth transitions */}
      <div
        className="feed-container px-2 [--feed-row-h:60px] max-md:px-1 max-md:[--feed-row-h:56px]"
        style={{ height: `calc(var(--feed-row-h) * ${visibleCount})` } as React.CSSProperties}
      >
        {items.map((item, i) => (
          <div
            key={item.uid}
            className={`feed-item ${item.uid === enteringUid ? "feed-item-enter" : ""}`}
            style={{
              transform: `translateY(calc(var(--feed-row-h) * ${i}))`,
              height: "var(--feed-row-h)",
            }}
          >
            <CompactEventRow event={item.event} />
          </div>
        ))}
      </div>

    </div>
  );
}
