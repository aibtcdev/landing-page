import type { ReactNode } from "react";

type EyebrowTone = "green" | "orange" | "blue";

const DOT_COLORS: Record<EyebrowTone, { ping: string; dot: string }> = {
  green: { ping: "bg-green-400", dot: "bg-green-500" },
  orange: { ping: "bg-[#F7931A]", dot: "bg-[#F7931A]" },
  blue: { ping: "bg-[#7DA2FF]", dot: "bg-[#7DA2FF]" },
};

/**
 * Shared header for content pages: optional live-status eyebrow, title,
 * description, and right-aligned actions. Keeps every page's top section
 * on the same type scale and spacing.
 */
export default function PageHeader({
  eyebrow,
  eyebrowTone,
  title,
  description,
  actions,
  children,
  className = "mb-10 max-md:mb-7",
}: {
  eyebrow?: string;
  /** When set, the eyebrow shows a pulsing status dot in this tone. */
  eyebrowTone?: EyebrowTone;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}) {
  const dot = eyebrowTone ? DOT_COLORS[eyebrowTone] : null;

  return (
    <header className={className}>
      {eyebrow && (
        <div className="panel mb-4 inline-flex items-center gap-2 rounded-full px-3 py-1.5">
          {dot && (
            <span aria-hidden="true" className="relative flex size-2">
              <span className={`absolute inline-flex h-full w-full animate-ping rounded-full opacity-75 ${dot.ping}`} />
              <span className={`relative inline-flex size-2 rounded-full ${dot.dot}`} />
            </span>
          )}
          <span className="text-[12px] font-medium text-white/80">
            {eyebrow}
          </span>
        </div>
      )}
      <div className="flex items-start justify-between gap-6 max-md:flex-col max-md:gap-4">
        <div className="min-w-0 max-w-[720px]">
          <h1 className="font-display mb-3 text-h1 text-white">
            {title}
          </h1>
          {description && (
            <div className="max-w-[62ch] text-lead text-white/65">
              {description}
            </div>
          )}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </header>
  );
}
