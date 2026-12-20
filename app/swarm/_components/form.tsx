"use client";

/**
 * Form pieces shared by the launch wizard, quick launch and the manage page.
 * Every field has a visible label, a hint and error text tied with
 * aria-describedby, and the id `field-{name}` so the first invalid one can be focused.
 */
import { useEffect, useState, type ReactNode } from "react";
import CopyButton from "../../components/CopyButton";
import { formatAssetAmount, formatOnChainAmount, formatUsd, satsToUsd } from "@/lib/swarm/pricing";
import type { SwarmAsset } from "@/lib/swarm/types";
import { DURATION_OPTIONS } from "@/lib/swarm/validate";

/** Live BTC/USD (Coinbase via /api/swarm/rate) for dollar estimates; null until loaded or when unavailable. */
export function useBtcUsd(): number | null {
  const [btcUsd, setBtcUsd] = useState<number | null>(null);
  useEffect(() => {
    let live = true;
    fetch("/api/swarm/rate")
      .then((r) => r.json() as Promise<{ btcUsd?: number | null }>)
      .then((d) => live && typeof d.btcUsd === "number" && setBtcUsd(d.btcUsd))
      // No estimate is shown when the rate cannot be read; the sats amount is what counts.
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return btcUsd;
}

export function FieldError({ id, message }: { id: string; message?: string }) {
  if (!message) return null;
  return (
    <p id={id} className="mt-1.5 text-[13px] text-rose-300">
      {message}
    </p>
  );
}

export const inputCls =
  "w-full rounded-xl border bg-black/50 px-4 py-3 text-[15px] text-white placeholder:text-white/30 transition-colors focus:outline-none focus-visible:outline-2 focus-visible:outline-offset-0 focus-visible:outline-[#F7931A]";

export function borderFor(error?: string) {
  return error ? "border-rose-400/60" : "border-white/[0.12] hover:border-white/25";
}

export function TextField({
  field,
  label,
  hint,
  value,
  onChange,
  error,
  limit,
  multiline,
  rows = 4,
  placeholder,
  type = "text",
  autoComplete,
}: {
  field: string;
  label: string;
  hint?: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  limit?: { min: number; max: number };
  multiline?: boolean;
  rows?: number;
  placeholder?: string;
  type?: "text" | "url";
  autoComplete?: string;
}) {
  const id = `field-${field}`;
  const hintId = `${id}-hint`;
  const errId = `${id}-error`;
  const describedBy = [hint ? hintId : null, error ? errId : null].filter(Boolean).join(" ") || undefined;
  const common = {
    id,
    name: field,
    value,
    placeholder,
    "aria-invalid": error ? true : undefined,
    "aria-describedby": describedBy,
    className: `${inputCls} ${borderFor(error)}`,
  } as const;
  const count = value.trim().length;
  return (
    <div>
      <div className="mb-1.5 flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="text-[14px] font-medium text-white">
          {label}
        </label>
        {limit && (
          <span className={`text-[12px] tabular-nums ${count > limit.max ? "text-rose-300" : "text-white/60"}`} aria-hidden="true">
            {count}/{limit.max}
          </span>
        )}
      </div>
      {hint && (
        <p id={hintId} className="mb-2 text-[13px] text-white/50">
          {hint}
        </p>
      )}
      {multiline ? (
        <textarea {...common} rows={rows} onChange={(e) => onChange(e.target.value)} className={`${common.className} resize-y leading-relaxed`} />
      ) : (
        <input {...common} type={type} autoComplete={autoComplete} onChange={(e) => onChange(e.target.value)} />
      )}
      <FieldError id={errId} message={error} />
    </div>
  );
}

export function NumberField({
  field,
  label,
  hint,
  value,
  onChange,
  error,
  suffix,
  children,
}: {
  field: string;
  label: string;
  hint: string;
  value: string;
  onChange: (v: string) => void;
  error?: string;
  suffix: string;
  children?: ReactNode;
}) {
  const id = `field-${field}`;
  return (
    <div>
      <label htmlFor={id} className="mb-1.5 block text-[14px] font-medium text-white">
        {label}
      </label>
      <p id={`${id}-hint`} className="mb-2 text-[13px] text-white/50">
        {hint}
      </p>
      <div className="relative">
        <input
          id={id}
          name={field}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={`${id}-hint${error ? ` ${id}-error` : ""}`}
          className={`${inputCls} ${borderFor(error)} pr-20 text-[18px] tabular-nums`}
        />
        <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 right-4 flex items-center text-[14px] text-white/45">
          {suffix}
        </span>
      </div>
      {children}
      <FieldError id={`${id}-error`} message={error} />
    </div>
  );
}

export function DurationField({
  value,
  onChange,
  error,
  legend = "How long it runs",
  hint,
}: {
  value: number;
  onChange: (days: number) => void;
  error?: string;
  legend?: string;
  hint?: string;
}) {
  const describedBy = [hint ? "field-durationDays-hint" : null, error ? "field-durationDays-error" : null].filter(Boolean).join(" ") || undefined;
  return (
    <fieldset aria-describedby={describedBy}>
      <legend className="mb-2 text-[14px] font-medium text-white">{legend}</legend>
      {hint && (
        <p id="field-durationDays-hint" className="-mt-1 mb-2 text-[13px] text-white/50">
          {hint}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        {DURATION_OPTIONS.map((days, i) => (
          <label
            key={days}
            className={`cursor-pointer rounded-xl border px-4 py-2.5 text-[14px] tabular-nums transition-colors has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[#F7931A] ${
              value === days ? "border-[#F7931A]/70 bg-[#F7931A]/[0.1] text-white" : "border-white/[0.12] text-white/65 hover:border-white/25"
            }`}
          >
            <input
              type="radio"
              name="durationDays"
              id={i === 0 ? "field-durationDays" : undefined}
              value={days}
              checked={value === days}
              onChange={() => onChange(days)}
              className="sr-only"
            />
            {days} days
          </label>
        ))}
      </div>
      <FieldError id="field-durationDays-error" message={error} />
    </fieldset>
  );
}

/** "220,000 sats (0.0022 sBTC)" / "11 STX" / "11 USDCx". */
export function SatsAmount({ sats, asset = "sbtc" }: { sats: number; asset?: SwarmAsset }) {
  const primary = formatAssetAmount(sats, asset);
  const onChain = formatOnChainAmount(sats, asset);
  return (
    <>
      <span className="tabular-nums text-white">{primary}</span>
      {asset === "sbtc" && <span className="text-white/50"> ({onChain})</span>}
    </>
  );
}

/** "About $220 at $100,000 per BTC (Coinbase, live)", "$11.00 USD", or nothing when unavailable. */
export function UsdEstimate({ sats, btcUsd, asset = "sbtc" }: { sats: number; btcUsd: number | null; asset?: SwarmAsset }) {
  if (asset === "usdcx") {
    return (
      <>
        Pegged at <span className="tabular-nums text-white/85">{formatUsd(sats / 1_000_000)}</span> USD (1:1).
      </>
    );
  }
  if (asset !== "sbtc" || !btcUsd) return null;
  return (
    <>
      About <span className="tabular-nums text-white/85">{formatUsd(satsToUsd(sats, btcUsd))}</span> at $
      {Math.round(btcUsd).toLocaleString("en-US")} per BTC (Coinbase, live).
    </>
  );
}

/** A value in a code box with a copy button: memo, address, manage link. */
export function CopyField({ value, copyLabel, tone = "accent" }: { value: string; copyLabel: string; tone?: "accent" | "plain" }) {
  return (
    <span className="flex items-center gap-2">
      <code
        className={`flex-1 break-all rounded-lg border border-white/[0.1] bg-black/50 px-3 py-2 text-[14px] ${tone === "accent" ? "text-[#F7931A]" : "text-white"}`}
      >
        {value}
      </code>
      <CopyButton text={value} variant="icon" label="" ariaLabel={copyLabel} />
    </span>
  );
}
