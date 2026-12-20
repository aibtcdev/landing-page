import BitcoinMark from "@/app/components/BitcoinMark";
import type { SwarmAsset } from "@/lib/swarm/types";

/**
 * Inlined official brand marks for AIBTC Swarm settlement assets:
 * - sBTC: official Bitcoin orange mark (`BitcoinMark`)
 * - STX: official Stacks logomark (#5546FF)
 * - USDCx: official Circle USDC blue mark (#2775CA) with xReserve indicator
 */
export default function AssetIcon({
  asset,
  size = 16,
  className,
}: {
  asset: SwarmAsset;
  size?: number;
  className?: string;
}) {
  if (asset === "sbtc") {
    return <BitcoinMark size={size} className={className} />;
  }

  if (asset === "stx") {
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 64 64"
        fill="none"
        aria-hidden="true"
        focusable="false"
        className={className}
      >
        <circle cx="32" cy="32" r="32" fill="#5546FF" />
        {/* Official Stacks (STX) crossed-bars logomark */}
        <path
          fill="#FFFFFF"
          d="M44.6 47H39.1L32 36.1L24.9 47H19.4L29.1 32.5H17V28.2H47V32.5H34.9L44.6 47ZM47 25.8H17V21.5H29.1L19.6 7H25.1L32 17.6L38.9 7H44.4L34.9 21.5H47V25.8Z"
          transform="translate(0 5)"
        />
      </svg>
    );
  }

  // usdcx: Circle USDC blue emblem (#2775CA)
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      <circle cx="32" cy="32" r="32" fill="#2775CA" />
      {/* Outer USDC parenthesis arcs */}
      <path
        d="M24.2 14.3A19.2 19.2 0 0 0 24.2 49.7"
        stroke="#FFFFFF"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      <path
        d="M39.8 14.3A19.2 19.2 0 0 1 39.8 49.7"
        stroke="#FFFFFF"
        strokeWidth="3.2"
        strokeLinecap="round"
      />
      {/* Dollar sign */}
      <path
        d="M32 18V46M37.5 24.8C37.5 22.1 35 20.5 31.8 20.5C28.5 20.5 26.2 22.2 26.2 24.7C26.2 27.3 28.4 28.4 32 29.3C35.8 30.2 38 31.5 38 34.6C38 37.5 35.4 39.4 31.8 39.4C28.2 39.4 25.7 37.6 25.5 34.7"
        stroke="#FFFFFF"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}
