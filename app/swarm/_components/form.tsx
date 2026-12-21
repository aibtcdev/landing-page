"use client";

/**
 * Form pieces shared by the launch form and manage page.
 * Every field has a visible label, a hint and error text tied with
 * aria-describedby, and the id `field-{name}` so the first invalid one can be focused.
 */
import CopyButton from "../../components/CopyButton";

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
