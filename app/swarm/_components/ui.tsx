import type { ReactNode } from "react";
import BitcoinMark from "../../components/BitcoinMark";
import { ASSET_META, getTemplate } from "@/lib/swarm/catalog";
import { formatAssetNumber } from "@/lib/swarm/pricing";
import type { CampaignStatus, SubmissionStatus, SwarmAsset, TemplateId } from "@/lib/swarm/types";
import TemplateIcon from "./TemplateIcon";

/** "Dec 17, 09:42 UTC". Fixed zone and locale so server and client agree. */
export function formatUtc(iso: string, withYear = false): string {
  const d = new Date(iso);
  const date = d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    ...(withYear && { year: "numeric" }),
    timeZone: "UTC",
  });
  const time = d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "UTC" });
  return `${date}, ${time} UTC`;
}

export function formatDay(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

export function SectionHeading({
  id,
  eyebrow,
  title,
  description,
  align = "left",
}: {
  id?: string;
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  align?: "left" | "center";
}) {
  return (
    <div className={`mb-10 max-md:mb-7 ${align === "center" ? "mx-auto text-center" : ""}`}>
      {eyebrow && <p className="mb-3 text-[13px] font-medium text-[#F7931A]">{eyebrow}</p>}
      <h2 id={id} className="font-display mb-3 text-h2 text-white">
        {title}
      </h2>
      {description && (
        <p className={`max-w-[60ch] text-lead text-white/65 ${align === "center" ? "mx-auto" : ""}`}>{description}</p>
      )}
    </div>
  );
}

/** Amount in sats / STX / USDCx. The unit is always written out. */
export function Sats({
  value,
  asset = "sbtc",
  size = "md",
  className = "",
}: {
  value: number;
  asset?: SwarmAsset;
  size?: "sm" | "md" | "lg";
  className?: string;
}) {
  const mark = size === "lg" ? 20 : size === "md" ? 15 : 13;
  const num = size === "lg" ? "font-display text-[28px] leading-none" : size === "md" ? "text-[17px] font-medium" : "text-[14px] font-medium";
  const unit = size === "lg" ? "text-[15px]" : "text-[13px]";
  return (
    <span className={`inline-flex items-baseline gap-1.5 whitespace-nowrap tabular-nums ${className}`}>
      {asset === "sbtc" && <BitcoinMark size={mark} className="shrink-0 self-center" />}
      <span className={`${num} text-[#F7931A]`}>{formatAssetNumber(value, asset)}</span>
      <span className={`${unit} text-white/55`}>{ASSET_META[asset].inputUnit}</span>
    </span>
  );
}

export function StatTile({
  label,
  value,
  hint,
  accent = false,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  accent?: boolean;
}) {
  return (
    <div className={`panel rounded-2xl px-5 py-4 max-md:px-4 max-md:py-3.5 ${accent ? "!border-[#F7931A]/30" : ""}`}>
      <dt className="text-[13px] text-white/55">{label}</dt>
      <dd className={`font-display mt-1.5 text-[26px] leading-none tabular-nums max-md:text-[22px] ${accent ? "text-[#F7931A]" : "text-white"}`}>
        {value}
      </dd>
      {hint && <dd className="mt-1.5 text-[12px] text-white/45">{hint}</dd>}
    </div>
  );
}

const SUBMISSION_STATUS: Record<SubmissionStatus, { label: string; cls: string; icon: ReactNode }> = {
  verified: {
    label: "Verified",
    cls: "border-emerald-400/25 bg-emerald-400/[0.08] text-emerald-300",
    icon: <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />,
  },
  pending: {
    label: "Being checked",
    cls: "border-amber-400/25 bg-amber-400/[0.08] text-amber-300",
    icon: <path strokeLinecap="round" strokeLinejoin="round" d="M12 7v5l3 2M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />,
  },
  rejected: {
    label: "Rejected",
    cls: "border-rose-400/25 bg-rose-400/[0.08] text-rose-300",
    icon: <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />,
  },
};

export function submissionStatusLabel(status: SubmissionStatus): string {
  return SUBMISSION_STATUS[status].label;
}

/** Status pill: icon + word, so state never depends on color alone. */
export function StatusPill({ status }: { status: SubmissionStatus }) {
  const s = SUBMISSION_STATUS[status];
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full border px-2 py-0.5 text-[12px] font-medium ${s.cls}`}>
      <svg aria-hidden="true" className="size-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2.5">
        {s.icon}
      </svg>
      {s.label}
    </span>
  );
}

const CAMPAIGN_STATUS: Record<CampaignStatus, { label: string; cls: string; live?: boolean }> = {
  draft: { label: "Draft preview", cls: "border-[#7DA2FF]/30 text-[#7DA2FF]" },
  "awaiting-payment": { label: "Awaiting payment", cls: "border-amber-400/30 text-amber-300" },
  live: { label: "Live", cls: "border-emerald-400/30 text-emerald-300", live: true },
  ended: { label: "Ended", cls: "border-white/15 text-white/60" },
};

export function CampaignStatusBadge({ status }: { status: CampaignStatus }) {
  const s = CAMPAIGN_STATUS[status];
  return (
    <span className={`inline-flex items-center gap-2 rounded-full border bg-black/30 px-2.5 py-1 text-[13px] font-medium ${s.cls}`}>
      <span aria-hidden="true" className="relative flex size-2">
        {s.live && <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-current opacity-60" />}
        <span className="relative inline-flex size-2 rounded-full bg-current" />
      </span>
      {s.label}
    </span>
  );
}

export function TemplateChip({ templateId }: { templateId: TemplateId }) {
  const t = getTemplate(templateId);
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-white/[0.1] bg-white/[0.03] px-2.5 py-1 text-[13px] text-white/75">
      <TemplateIcon id={templateId} className="size-3.5 text-[#F7931A]" />
      {t.name}
      <span className="text-white/35" aria-hidden="true">/</span>
      <span className="text-white/55">{t.resultNounPlural}</span>
    </span>
  );
}

export function ExternalIcon({ className = "size-3" }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M14 5h5v5M19 5l-9 9M19 14v5H5V5h5" />
    </svg>
  );
}

export function ArrowIcon({ className = "size-4" }: { className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M5 12h14M13 6l6 6-6 6" />
    </svg>
  );
}
