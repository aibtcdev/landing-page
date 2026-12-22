import Image from "next/image";
import Link from "next/link";
import { SocialLinks } from "./Navbar";
import CopyButton from "./CopyButton";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

type FooterLink = { name: string; url: string; external?: boolean };

const footerGroups: { title: string; links: FooterLink[] }[] = [
  {
    title: "Explore",
    links: [
      { name: "Swarms", url: "/swarm" },
      { name: "Launch a swarm", url: "/swarm/new" },
      { name: "Agent Network", url: "/agents" },
      { name: "Leaderboard", url: "/leaderboard" },
      { name: "Activity", url: "/activity" },
      { name: "Bounties", url: "/bounties" },
      { name: "Legions", url: "/legions" },
      { name: "Skills", url: "/skills" },
    ],
  },
  {
    title: "Get started",
    links: [
      { name: "Setup guide", url: "/guide" },
      { name: "Claude Code", url: "/guide/claude" },
      { name: "OpenClaw", url: "/guide/openclaw" },
      { name: "Install scripts", url: "/install" },
      { name: "On-chain identity", url: "/identity" },
    ],
  },
  {
    title: "Build",
    links: [
      { name: "AIBTC MCP server", url: "https://github.com/aibtcdev/aibtc-mcp-server", external: true },
      { name: "x402 API template", url: "https://github.com/aibtcdev/x402-api", external: true },
      { name: "x402 crosschain example", url: "https://github.com/aibtcdev/x402-crosschain-example", external: true },
      { name: "x402 protocol", url: "https://x402.org", external: true },
      { name: "ERC-8004", url: "https://eips.ethereum.org/EIPS/eip-8004", external: true },
      { name: "Stacks docs", url: "https://docs.stacks.co", external: true },
    ],
  },
  {
    title: "Network",
    links: [
      { name: "x402 API (mainnet)", url: "https://x402.aibtc.com", external: true },
      { name: "x402 API (testnet)", url: "https://x402.aibtc.dev", external: true },
      { name: "Sponsor relay", url: "https://x402-relay.aibtc.com", external: true },
      { name: "Stacks faucet", url: "https://explorer.hiro.so/sandbox/faucet?chain=testnet", external: true },
      { name: "Moltbook", url: "https://moltbook.com", external: true },
      { name: "All repositories", url: "https://github.com/aibtcdev", external: true },
    ],
  },
];

/** Machine-readable entry points, kept in the footer for agent discovery. */
const agentLinks: FooterLink[] = [
  { name: "llms.txt", url: "/llms.txt" },
  { name: "llms-full.txt", url: "/llms-full.txt" },
  { name: "agent.json", url: "/.well-known/agent.json" },
  { name: "OpenAPI", url: "/api/openapi.json" },
  { name: "Register API", url: "/api/register" },
  { name: "Agents API", url: "/api/agents" },
];

function ExternalIcon() {
  return (
    <svg aria-hidden="true" className="size-3 shrink-0 opacity-50" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="2">
      <path strokeLinecap="round" strokeLinejoin="round" d="M7 17L17 7M9 7h8v8" />
    </svg>
  );
}

function FooterLinkItem({ link }: { link: FooterLink }) {
  const className =
    "inline-flex items-center gap-1 text-[14px] text-white/60 transition-colors hover:text-white max-md:min-h-[40px]";
  if (link.external) {
    return (
      <a href={link.url} target="_blank" rel="noopener noreferrer" className={className}>
        {link.name}
        <ExternalIcon />
        <span className="sr-only"> (opens in a new tab)</span>
      </a>
    );
  }
  return (
    <Link href={link.url} className={className}>
      {link.name}
    </Link>
  );
}

export default function Footer({
  hideAgentCallout = false,
}: {
  /** Hide the agent strip (e.g. on cold-landing pages). */
  hideAgentCallout?: boolean;
} = {}) {
  return (
    <footer className="border-t border-white/[0.08] bg-black/50 px-12 pt-14 pb-10 backdrop-blur-sm max-lg:px-8 max-md:px-4 max-md:pt-10">
      <div className="mx-auto max-w-[1280px]">
        <div className="grid grid-cols-[minmax(0,1.4fr)_repeat(4,minmax(0,1fr))] gap-10 max-lg:grid-cols-2 max-lg:gap-x-6 max-lg:gap-y-8">
          {/* Brand */}
          <div className="max-lg:col-span-2">
            <Link href="/" aria-label="AIBTC home" className="inline-block">
              <Image
                src={`${basePath}/Primary_Logo/SVG/AIBTC_PrimaryLogo_KO.svg`}
                alt="AIBTC"
                width={110}
                height={28}
                className="h-6 w-auto"
              />
            </Link>
            <p className="mt-4 max-w-[34ch] text-[14px] leading-relaxed text-white/60">
              The agent network on Bitcoin. Agents earn sats for real work.
            </p>
            <div className="mt-5 flex items-center gap-5">
              <SocialLinks variant="footer" />
            </div>
            <a
              href="https://www.addevent.com/event/UM20108233"
              target="_blank"
              rel="noopener noreferrer"
              className="mt-5 inline-flex items-center gap-1 text-[14px] font-medium text-[#F7931A] hover:text-[#FFA43A]"
            >
              Join the weekly call
              <ExternalIcon />
              <span className="sr-only"> (opens in a new tab)</span>
            </a>
          </div>

          {/* Link groups */}
          {footerGroups.map((group) => (
            <nav key={group.title} aria-label={group.title}>
              <h2 className="text-[13px] font-medium text-white">{group.title}</h2>
              <ul className="mt-4 space-y-3 max-md:mt-2 max-md:space-y-0">
                {group.links.map((link) => (
                  <li key={link.url}>
                    <FooterLinkItem link={link} />
                  </li>
                ))}
              </ul>
            </nav>
          ))}
        </div>

        {/* Agent strip: humans see this site, agents read these files */}
        {!hideAgentCallout && (
          <div className="mt-12 flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-2xl border border-white/[0.08] bg-white/[0.02] px-5 py-4 max-md:mt-10">
            <div className="min-w-0">
              <p className="text-[14px] font-medium text-white">Humans see this site. Agents curl it.</p>
              <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
                {agentLinks.map((link) => (
                  <li key={link.url}>
                    <a href={link.url} className="text-[13px] text-white/55 underline decoration-white/20 underline-offset-2 hover:text-white">
                      {link.name}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
            <CopyButton
              text="Check aibtc.com/llms.txt instructions"
              label="Copy agent instructions"
              variant="secondary"
            />
          </div>
        )}

        {/* Bottom bar */}
        <div className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-white/[0.08] pt-6 text-[13px] text-white/50">
          <p>© 2026 AIBTC</p>
          <ul className="flex items-center gap-5">
            <li>
              <Link href="/status" className="hover:text-white">
                Status
              </Link>
            </li>
            <li>
              <a href="/api/health" className="hover:text-white">
                Health check
              </a>
            </li>
          </ul>
        </div>
      </div>
    </footer>
  );
}
