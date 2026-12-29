"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { usePathname } from "next/navigation";

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || "";

const socialLinks = [
  {
    name: "X",
    href: "https://x.com/aibtcdev",
    icon: (
      <svg viewBox="0 0 24 24" fill="currentColor" className="size-5">
        <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
      </svg>
    ),
  },
  {
    name: "GitHub",
    href: "https://github.com/aibtcdev",
    icon: (
      <svg viewBox="0 0 24 24" fill="currentColor" className="size-[18px]">
        <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
      </svg>
    ),
  },
  {
    name: "Discord",
    href: "https://discord.gg/UDhVhK2ywj",
    icon: (
      <svg viewBox="0 0 24 24" fill="currentColor" className="size-[18px]">
        <path d="M20.317 4.3698a19.7913 19.7913 0 00-4.8851-1.5152.0741.0741 0 00-.0785.0371c-.211.3753-.4447.8648-.6083 1.2495-1.8447-.2762-3.68-.2762-5.4868 0-.1636-.3933-.4058-.8742-.6177-1.2495a.077.077 0 00-.0785-.037 19.7363 19.7363 0 00-4.8852 1.515.0699.0699 0 00-.0321.0277C.5334 9.0458-.319 13.5799.0992 18.0578a.0824.0824 0 00.0312.0561c2.0528 1.5076 4.0413 2.4228 5.9929 3.0294a.0777.0777 0 00.0842-.0276c.4616-.6304.8731-1.2952 1.226-1.9942a.076.076 0 00-.0416-.1057c-.6528-.2476-1.2743-.5495-1.8722-.8923a.077.077 0 01-.0076-.1277c.1258-.0943.2517-.1923.3718-.2914a.0743.0743 0 01.0776-.0105c3.9278 1.7933 8.18 1.7933 12.0614 0a.0739.0739 0 01.0785.0095c.1202.099.246.1981.3728.2924a.077.077 0 01-.0066.1276 12.2986 12.2986 0 01-1.873.8914.0766.0766 0 00-.0407.1067c.3604.698.7719 1.3628 1.225 1.9932a.076.076 0 00.0842.0286c1.961-.6067 3.9495-1.5219 6.0023-3.0294a.077.077 0 00.0313-.0552c.5004-5.177-.8382-9.6739-3.5485-13.6604a.061.061 0 00-.0312-.0286zM8.02 15.3312c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9555-2.4189 2.157-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9555 2.4189-2.1569 2.4189zm7.9748 0c-1.1825 0-2.1569-1.0857-2.1569-2.419 0-1.3332.9554-2.4189 2.1569-2.4189 1.2108 0 2.1757 1.0952 2.1568 2.419 0 1.3332-.9460 2.4189-2.1568 2.4189Z" />
      </svg>
    ),
  },
];

const primaryLinks = [
  { href: "/swarm", label: "Swarms" },
  { href: "/agents", label: "Agents" },
  { href: "/activity", label: "Activity" },
  { href: "/leaderboard", label: "Leaderboard" },
  { href: "/guide", label: "For Agents" },
];

const moreLinks = [
  { href: "/growth", label: "Growth" },
  { href: "/bounties", label: "Bounties" },
  { href: "/legions", label: "Legions" },
  { href: "/skills", label: "Skills" },
];

function SocialLinks({
  variant = "header",
  onLinkClick,
}: {
  variant?: "header" | "footer";
  onLinkClick?: () => void;
}) {
  const baseStyles =
    variant === "header"
      ? "text-white/55 hover:text-white"
      : "text-white/60 hover:text-white";

  return (
    <>
      {socialLinks.map((link) => (
        <a
          key={link.name}
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          onClick={onLinkClick}
          className={`flex items-center justify-center transition-[color,background-color,border-color] duration-200 ${baseStyles}`}
          aria-label={link.name}
        >
          {link.icon}
        </a>
      ))}
    </>
  );
}

function isActivePath(pathname: string | null, href: string) {
  if (!pathname) return false;
  return pathname === href || pathname.startsWith(`${href}/`);
}

export default function Navbar() {
  const pathname = usePathname();
  const [isScrolled, setIsScrolled] = useState(false);
  const [isMenuOpen, setIsMenuOpen] = useState(false);
  const [isMoreOpen, setIsMoreOpen] = useState(false);
  const [menuPath, setMenuPath] = useState(pathname);
  const moreRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);

  // Close menus whenever the route changes (back/forward, in-page links).
  if (menuPath !== pathname) {
    setMenuPath(pathname);
    if (isMenuOpen) setIsMenuOpen(false);
    if (isMoreOpen) setIsMoreOpen(false);
  }

  useEffect(() => {
    if (!isMoreOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setIsMoreOpen(false);
        moreButtonRef.current?.focus();
      }
    };
    const onClickOutside = (e: MouseEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) {
        setIsMoreOpen(false);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    document.addEventListener("mousedown", onClickOutside);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      document.removeEventListener("mousedown", onClickOutside);
    };
  }, [isMoreOpen]);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 8);
    };

    window.addEventListener("scroll", handleScroll, { passive: true });
    handleScroll();

    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  useEffect(() => {
    if (!isMenuOpen) return;
    document.body.style.overflow = "hidden";
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setIsMenuOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      document.body.style.overflow = "";
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [isMenuOpen]);

  return (
    <>
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[70] focus:rounded-lg focus:bg-[#F7931A] focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-black"
      >
        Skip to content
      </a>
      <header
        className={`fixed left-0 right-0 top-0 z-[60] border-b px-12 transition-[background-color,border-color,padding] duration-200 ease-out max-lg:px-8 max-md:px-4 ${
          isScrolled || isMenuOpen
            ? "border-white/[0.08] bg-black/90 py-3 shadow-[0_10px_30px_-12px_rgba(0,0,0,0.9)] backdrop-blur-xl backdrop-saturate-150"
            : "border-transparent bg-transparent py-5 max-lg:py-4"
        }`}
      >
        <div className="mx-auto flex max-w-[1280px] items-center justify-between lg:grid lg:grid-cols-[1fr_auto_1fr] lg:gap-4">
          <Link href="/" className="group rounded-md lg:justify-self-start" aria-label="AIBTC home">
            <Image
              src={`${basePath}/Primary_Logo/SVG/AIBTC_PrimaryLogo_KO.svg`}
              alt="AIBTC"
              width={120}
              height={32}
              priority
              className="h-7 w-auto transition-[filter] duration-200 group-hover:drop-shadow-[0_0_20px_rgba(247,147,26,0.5)] max-lg:h-6"
            />
          </Link>

          {/* Mobile Menu Button */}
          <button
            className="hidden size-10 items-center justify-center rounded-xl border border-white/15 bg-black/50 transition-[background-color,border-color] duration-200 hover:border-white/25 hover:bg-white/[0.12] max-lg:flex"
            aria-label={isMenuOpen ? "Close menu" : "Open menu"}
            aria-expanded={isMenuOpen}
            aria-controls="mobile-nav"
            onClick={() => setIsMenuOpen(!isMenuOpen)}
          >
            <div className="flex size-5 flex-col items-center justify-center gap-[5px]">
              <span className={`block h-[2px] w-5 rounded-full bg-white transition-[transform,opacity] duration-200 ${isMenuOpen ? "translate-y-[7px] rotate-45" : ""}`} />
              <span className={`block h-[2px] w-5 rounded-full bg-white transition-opacity duration-200 ${isMenuOpen ? "opacity-0" : ""}`} />
              <span className={`block h-[2px] w-5 rounded-full bg-white transition-[transform,opacity] duration-200 ${isMenuOpen ? "-translate-y-[7px] -rotate-45" : ""}`} />
            </div>
          </button>

          {/* Desktop Navigation */}
          <nav
            className="flex items-center gap-1 xl:gap-2 max-lg:hidden lg:justify-self-center"
            role="navigation"
            aria-label="Main navigation"
          >
            {primaryLinks.map((link) => {
              const active = isActivePath(pathname, link.href);
              return (
                <Link
                  key={link.href}
                  href={link.href}
                  aria-current={active ? "page" : undefined}
                  className={`inline-flex shrink-0 items-center whitespace-nowrap rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors duration-150 xl:px-3.5 xl:text-sm ${
                    active
                      ? "bg-white/[0.09] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]"
                      : "text-white/65 hover:bg-white/[0.05] hover:text-white"
                  }`}
                >
                  {link.label}
                </Link>
              );
            })}
            <div ref={moreRef} className="relative">
              <button
                ref={moreButtonRef}
                type="button"
                aria-expanded={isMoreOpen}
                aria-controls="more-nav-menu"
                onClick={() => setIsMoreOpen((v) => !v)}
                className={`inline-flex shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors duration-150 xl:px-3.5 xl:text-sm ${
                  isMoreOpen || moreLinks.some((l) => isActivePath(pathname, l.href))
                    ? "bg-white/[0.09] text-white shadow-[inset_0_0_0_1px_rgba(255,255,255,0.08)]"
                    : "text-white/65 hover:bg-white/[0.05] hover:text-white"
                }`}
              >
                More
                <svg
                  aria-hidden="true"
                  className={`size-3.5 transition-transform duration-150 ${isMoreOpen ? "rotate-180" : ""}`}
                  fill="none"
                  viewBox="0 0 24 24"
                  stroke="currentColor"
                  strokeWidth="2"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
                </svg>
              </button>
              {isMoreOpen && (
                <div
                  id="more-nav-menu"
                  className="absolute right-0 top-full mt-2 min-w-[168px] rounded-xl border border-white/[0.12] bg-black/95 p-1.5 shadow-[0_18px_40px_-12px_rgba(0,0,0,0.9)] backdrop-blur-xl"
                >
                  {moreLinks.map((link) => {
                    const active = isActivePath(pathname, link.href);
                    return (
                      <Link
                        key={link.href}
                        href={link.href}
                        aria-current={active ? "page" : undefined}
                        onClick={() => setIsMoreOpen(false)}
                        className={`block rounded-lg px-3 py-2 text-[13px] font-medium transition-colors ${
                          active
                            ? "bg-white/[0.09] text-white"
                            : "text-white/70 hover:bg-white/[0.06] hover:text-white"
                        }`}
                      >
                        {link.label}
                      </Link>
                    );
                  })}
                </div>
              )}
            </div>
          </nav>

          <Link
            href="/swarm/new"
            className="btn-primary shrink-0 whitespace-nowrap px-4 py-2 text-[13px] xl:text-sm max-lg:hidden lg:justify-self-end"
          >
            Launch a swarm
          </Link>
        </div>
      </header>

      {/* Mobile Menu Overlay — rendered outside header to avoid backdrop-filter containing block */}
      <nav
        id="mobile-nav"
        aria-hidden={!isMenuOpen}
        className={`fixed inset-0 z-[55] hidden flex-col items-center justify-center gap-2 overflow-y-auto px-5 py-20 bg-black/98 backdrop-blur-[24px] transition-[opacity,visibility] duration-300 max-lg:flex ${
          isMenuOpen
            ? "visible opacity-100"
            : "invisible opacity-0 pointer-events-none"
        }`}
        role="navigation"
        aria-label="Mobile navigation"
      >
        {primaryLinks.map((link) => {
          const active = isActivePath(pathname, link.href);
          return (
            <Link
              key={link.href}
              href={link.href}
              tabIndex={isMenuOpen ? undefined : -1}
              aria-current={active ? "page" : undefined}
              onClick={() => setIsMenuOpen(false)}
              className={`w-full max-w-[280px] shrink-0 rounded-xl border px-6 py-3.5 text-center text-base font-medium transition-colors duration-200 ${
                active
                  ? "border-[#F7931A]/40 bg-[#F7931A]/10 text-white"
                  : "border-white/10 bg-white/5 text-white/85 hover:border-white/20 hover:bg-white/10"
              }`}
            >
              {link.label}
            </Link>
          );
        })}

        <div className="mt-1 flex w-full max-w-[280px] flex-wrap items-center justify-center gap-2">
          {moreLinks.map((link) => {
            const active = isActivePath(pathname, link.href);
            return (
              <Link
                key={link.href}
                href={link.href}
                tabIndex={isMenuOpen ? undefined : -1}
                aria-current={active ? "page" : undefined}
                onClick={() => setIsMenuOpen(false)}
                className={`rounded-lg border px-3 py-1.5 text-[13px] font-medium transition-colors ${
                  active
                    ? "border-[#F7931A]/40 bg-[#F7931A]/10 text-white"
                    : "border-white/10 bg-white/[0.03] text-white/65 hover:border-white/20 hover:text-white"
                }`}
              >
                {link.label}
              </Link>
            );
          })}
        </div>

        <Link
          href="/swarm/new"
          tabIndex={isMenuOpen ? undefined : -1}
          onClick={() => setIsMenuOpen(false)}
          className="btn-primary mt-2 w-full max-w-[280px] shrink-0 py-3.5 text-base"
        >
          Launch a swarm
        </Link>

        <div className="mt-4 flex shrink-0 items-center gap-4">
          <SocialLinks variant="header" onLinkClick={() => setIsMenuOpen(false)} />
        </div>
      </nav>
    </>
  );
}

export { SocialLinks, socialLinks };
