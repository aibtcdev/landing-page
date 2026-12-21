"use client";

import { useSyncExternalStore } from "react";
import { formatUtc } from "./ui";

function subscribe(onTick: () => void) {
  const id = setInterval(onTick, 1000);
  return () => clearInterval(id);
}
/** Whole seconds, so two reads within the same second return the same value. */
const nowSeconds = () => Math.floor(Date.now() / 1000);
/** No clock on the server: render placeholders, fill in after hydration. */
const serverSnapshot = () => null;

function split(totalSeconds: number) {
  const s = Math.max(0, totalSeconds);
  return {
    d: Math.floor(s / 86_400),
    h: Math.floor((s % 86_400) / 3_600),
    m: Math.floor((s % 3_600) / 60),
    s: s % 60,
  };
}

const pad = (n: number) => String(n).padStart(2, "0");

/**
 * Time left until `endsAt`. The ticking digits are hidden from screen readers
 * (a per-second announcement is noise); the end date is read instead.
 */
export default function Countdown({
  endsAt,
  size = "lg",
}: {
  endsAt: string;
  size?: "lg" | "sm";
}) {
  const now = useSyncExternalStore(subscribe, nowSeconds, serverSnapshot);
  const end = Math.floor(new Date(endsAt).getTime() / 1000);
  const ended = now !== null && now >= end;
  const parts = now === null ? null : split(end - now);
  const endLabel = formatUtc(endsAt, true);

  if (ended) {
    if (size === "sm") {
      return (
        <span className="text-[12px] text-white/60">
          Ended <time dateTime={endsAt}>{endLabel}</time>
        </span>
      );
    }
    return (
      <p className="text-[15px] text-white/70">
        Ended <time dateTime={endsAt}>{endLabel}</time>
      </p>
    );
  }

  const units: [string, string][] = parts
    ? [
        [String(parts.d), "days"],
        [pad(parts.h), "hrs"],
        [pad(parts.m), "min"],
        [pad(parts.s), "sec"],
      ]
    : [
        ["--", "days"],
        ["--", "hrs"],
        ["--", "min"],
        ["--", "sec"],
      ];

  if (size === "sm") {
    return (
      <span className="text-[12px] text-white/60">
        <span aria-hidden="true" className="tabular-nums text-white/85">
          {parts ? `${parts.d}d ${pad(parts.h)}h ${pad(parts.m)}m left` : "Ends"}
        </span>
        <span className="sr-only">
          Ends <time dateTime={endsAt}>{endLabel}</time>
        </span>
      </span>
    );
  }

  return (
    <div>
      <div aria-hidden="true" className="flex items-end gap-2 max-md:gap-1.5">
        {units.map(([value, label], i) => (
          <div key={label} className="flex items-end gap-2 max-md:gap-1.5">
            {i > 0 && <span className="pb-6 text-[20px] text-white/25 max-md:pb-5 max-md:text-[16px]">:</span>}
            <div className="flex min-w-[56px] flex-col items-center rounded-xl border border-white/[0.09] bg-black/40 px-3 py-2 max-md:min-w-[48px] max-md:px-2">
              <span className="font-display text-[28px] leading-none tabular-nums text-white max-md:text-[22px]">{value}</span>
              <span className="mt-1 text-[11px] text-white/65">{label}</span>
            </div>
          </div>
        ))}
      </div>
      <p className="mt-2 text-[13px] text-white/50">
        Ends <time dateTime={endsAt}>{endLabel}</time>
      </p>
    </div>
  );
}
