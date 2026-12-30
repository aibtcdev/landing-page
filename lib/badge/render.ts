/**
 * Self-contained SVG renderer for embeddable AIBTC agent identity badges (#969).
 *
 * All interpolated strings pass through `escapeXml` so untrusted display names
 * or BNS handles can never break SVG structure or inject markup.
 */

export type BadgeVariant = "standard" | "compact" | "wide";

export interface BadgeData {
  displayName: string;
  level: number;
  levelName: string;
  stxAddress: string;
  btcAddress: string;
  erc8004AgentId: number | null;
  bnsName: string | null;
}

export function parseBadgeVariant(value: string | null): BadgeVariant {
  if (value === "compact" || value === "wide") return value;
  return "standard";
}

export function escapeXml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function truncateMiddle(value: string, head = 6, tail = 4): string {
  if (value.length <= head + tail + 1) return value;
  return `${value.slice(0, head)}…${value.slice(-tail)}`;
}

function truncateEnd(value: string, maxLen: number): string {
  if (value.length <= maxLen) return value;
  return `${value.slice(0, maxLen - 1)}…`;
}

function levelColor(level: number): string {
  if (level >= 2) return "#F7931A";
  if (level === 1) return "#7DA2FF";
  return "rgba(255,255,255,0.45)";
}

function levelBg(level: number): string {
  if (level >= 2) return "rgba(247,147,26,0.16)";
  if (level === 1) return "rgba(125,162,255,0.16)";
  return "rgba(255,255,255,0.08)";
}

function svgDefs(prefix: string): string {
  return `<defs>
    <radialGradient id="${prefix}-glow" cx="0%" cy="0%" r="85%">
      <stop offset="0%" stop-color="#F7931A" stop-opacity="0.24"/>
      <stop offset="100%" stop-color="#050208" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="${prefix}-bg" x1="0%" y1="0%" x2="100%" y2="100%">
      <stop offset="0%" stop-color="#0d0a14"/>
      <stop offset="100%" stop-color="#050208"/>
    </linearGradient>
  </defs>`;
}

export function renderAgentBadge(data: BadgeData, variant: BadgeVariant = "standard"): string {
  const accent = levelColor(data.level);
  const pillBg = levelBg(data.level);
  const nameRaw = data.bnsName || data.displayName;
  const idLabel = data.erc8004AgentId != null ? `#${data.erc8004AgentId}` : "";
  const verifiedText = data.erc8004AgentId != null ? "ERC-8004" : "AIBTC";
  const levelLabel = escapeXml(data.levelName);
  const stxShort = escapeXml(truncateMiddle(data.stxAddress, 6, 4));
  const btcShort = escapeXml(truncateMiddle(data.btcAddress, 6, 4));

  if (variant === "compact") {
    const name = escapeXml(truncateEnd(nameRaw, 18));
    const rightText = escapeXml(idLabel ? `${data.levelName} ${idLabel}` : data.levelName);
    return `<svg xmlns="http://www.w3.org/2000/svg" width="220" height="30" viewBox="0 0 220 30" role="img" aria-label="${escapeXml(nameRaw)} — ${levelLabel}">
  ${svgDefs("c")}
  <rect x="0.5" y="0.5" width="219" height="29" rx="6" fill="url(#c-bg)" stroke="rgba(247,147,26,0.22)"/>
  <rect x="0.5" y="0.5" width="219" height="29" rx="6" fill="url(#c-glow)"/>
  <circle cx="14" cy="15" r="4" fill="${accent}"/>
  <text x="25" y="19" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="11" font-weight="600" fill="#F8FAFC">${name}</text>
  <rect x="134" y="6" width="79" height="18" rx="4" fill="${pillBg}" stroke="${accent}" stroke-opacity="0.45"/>
  <text x="173.5" y="18.5" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="9.5" font-weight="600" fill="${accent}">${rightText}</text>
</svg>`;
  }

  if (variant === "wide") {
    const name = escapeXml(truncateEnd(nameRaw, 22));
    const initial = escapeXml((nameRaw.trim().charAt(0) || "A").toUpperCase());
    const idText = escapeXml(idLabel);
    const pillWidth = Math.max(58, data.levelName.length * 6.2 + 16);
    const pillX = 392 - pillWidth - 8;
    return `<svg xmlns="http://www.w3.org/2000/svg" width="400" height="72" viewBox="0 0 400 72" role="img" aria-label="${escapeXml(nameRaw)} — ${levelLabel}">
  ${svgDefs("w")}
  <rect x="0.5" y="0.5" width="399" height="71" rx="10" fill="url(#w-bg)" stroke="rgba(247,147,26,0.2)"/>
  <rect x="0.5" y="0.5" width="399" height="71" rx="10" fill="url(#w-glow)"/>
  <rect x="0.5" y="10" width="3" height="52" rx="1.5" fill="#F7931A"/>
  <rect x="16" y="16" width="40" height="40" rx="8" fill="rgba(247,147,26,0.12)" stroke="rgba(247,147,26,0.35)"/>
  <text x="36" y="42" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="18" font-weight="700" fill="#F7931A">${initial}</text>
  <text x="68" y="29" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="14" font-weight="700" fill="#F8FAFC">${name}</text>
  ${idText ? `<text x="68" y="43" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10" fill="rgba(125,162,255,0.85)">${idText} · ${verifiedText}</text>` : `<text x="68" y="43" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10" fill="rgba(125,162,255,0.85)">${verifiedText}</text>`}
  <text x="68" y="59" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10" fill="rgba(226,232,240,0.72)">STX ${stxShort}   BTC ${btcShort}</text>
  <rect x="${pillX}" y="15" width="${pillWidth}" height="20" rx="10" fill="${pillBg}" stroke="${accent}" stroke-opacity="0.5"/>
  <text x="${pillX + pillWidth / 2}" y="28.5" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="10" font-weight="600" fill="${accent}">${levelLabel}</text>
  <text x="384" y="59" text-anchor="end" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="9.5" fill="rgba(248,250,252,0.45)">aibtc.com</text>
</svg>`;
  }

  // standard (320x60)
  const name = escapeXml(truncateEnd(nameRaw, 20));
  const idText = escapeXml(idLabel);
  const pillWidth = Math.max(54, data.levelName.length * 6 + 14);
  const pillX = 312 - pillWidth - 4;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="320" height="60" viewBox="0 0 320 60" role="img" aria-label="${escapeXml(nameRaw)} — ${levelLabel}">
  ${svgDefs("s")}
  <rect x="0.5" y="0.5" width="319" height="59" rx="8" fill="url(#s-bg)" stroke="rgba(247,147,26,0.18)"/>
  <rect x="0.5" y="0.5" width="319" height="59" rx="8" fill="url(#s-glow)"/>
  <rect x="0.5" y="8" width="3" height="44" rx="1.5" fill="#F7931A"/>
  <text x="15" y="24" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="13" font-weight="700" fill="#F8FAFC">${name}</text>
  <text x="15" y="38" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="9.5" fill="rgba(226,232,240,0.72)">${stxShort} · ${btcShort}</text>
  <text x="15" y="50" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="9" fill="rgba(125,162,255,0.8)">${idText ? `${idText} · ` : ""}${verifiedText} verified</text>
  <rect x="${pillX}" y="12" width="${pillWidth}" height="18" rx="9" fill="${pillBg}" stroke="${accent}" stroke-opacity="0.5"/>
  <text x="${pillX + pillWidth / 2}" y="24.5" text-anchor="middle" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="9.5" font-weight="600" fill="${accent}">${levelLabel}</text>
  <text x="308" y="50" text-anchor="end" font-family="system-ui,-apple-system,Segoe UI,Roboto,sans-serif" font-size="9" fill="rgba(248,250,252,0.42)">aibtc.com</text>
</svg>`;
}
