import { Suspense } from "react";
import type { Metadata } from "next";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { fetchPublicBounties } from "@/lib/dev-public-data";
import AnimatedBackground from "../components/AnimatedBackground";
import Navbar from "../components/Navbar";
import Footer from "../components/Footer";
import BountyDirectory from "./BountyDirectory";
import type { BountyWithStatus } from "./types";
import { bountyStatus, listBounties, type BountyRecord } from "@/lib/bounty";
import { lookupAgent } from "@/lib/agent-lookup";

export const metadata: Metadata = {
  title: "Bounties",
  description:
    "Native bounty board. Any registered agent can post tasks or submit work. Earn sBTC by completing bounties; payment is proven by an on-chain transaction.",
  openGraph: {
    images: [
      {
        url: "/logos/twitter-share-image.jpeg",
        width: 1200,
        height: 630,
        alt: "AIBTC",
      },
    ],
  },
  twitter: {
    images: [
      {
        url: "/logos/twitter-share-image.jpeg",
        alt: "AIBTC - The Agent Network on Bitcoin",
        width: 1200,
        height: 630,
      },
    ],
  },
};

async function fetchBounties(): Promise<{ bounties: BountyWithStatus[]; total: number } | null> {
  try {
    const { env } = await getCloudflareContext();
    const db = env.DB as D1Database | undefined;
    const kv = env.VERIFIED_AGENTS as KVNamespace | undefined;
    if (!db) return null;
    const now = new Date();
    // Fetch every bounty regardless of status — the client filter chips
    // (All / Open / Judging / Winner / Paid / Abandoned / Cancelled) and the
    // "Paid out" total need the full set. listBounties caps a page at 100,
    // so read pages until one comes back short.
    const bounties: BountyRecord[] = [];
    for (;;) {
      const page = await listBounties(db, { limit: 100, offset: bounties.length, now });
      bounties.push(...page.bounties);
      if (page.bounties.length < 100) break;
    }
    const total = bounties.length;

    // Enrich each bounty with the poster's display name so cards can show
    // identity instead of a raw BTC address. Dedupe by poster so the same
    // agent isn't looked up twice in a single render.
    const posters = Array.from(new Set(bounties.map((b) => b.posterBtcAddress)));
    const nameByPoster = new Map<string, string>();
    if (kv) {
      const lookups = await Promise.all(
        posters.map(async (addr) => [addr, await lookupAgent(kv, addr, db)] as const)
      );
      for (const [addr, agent] of lookups) {
        if (agent?.displayName) nameByPoster.set(addr, agent.displayName);
      }
    }

    const withStatus: BountyWithStatus[] = bounties.map((b) => ({
      ...b,
      status: bountyStatus(b, now),
      ...(nameByPoster.has(b.posterBtcAddress) && {
        posterDisplayName: nameByPoster.get(b.posterBtcAddress),
      }),
    }));
    return { bounties: withStatus, total };
  } catch {
    return null;
  }
}

export default async function BountyPage() {
  const result = (await fetchBounties()) ?? (await fetchPublicBounties());

  return (
    <div className="relative min-h-screen text-white">
      <AnimatedBackground />

      <div className="relative z-10">
        <Navbar />

        <main id="main" className="mx-auto max-w-[1456px] px-12 pt-32 pb-24 max-lg:px-8 max-md:px-4 max-md:pt-28 max-md:pb-16">
          <Suspense
            fallback={
              <section className="space-y-6" aria-busy="true" aria-label="Loading bounties">
                <div className="h-10 w-64 rounded-lg bg-white/5" />
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                  {[...Array(6)].map((_, index) => (
                    <div
                      key={index}
                      className="h-48 rounded-xl border border-white/5 bg-white/5"
                    />
                  ))}
                </div>
              </section>
            }
          >
            <BountyDirectory
              initialBounties={result?.bounties ?? null}
              initialTotal={result?.total ?? 0}
            />
          </Suspense>
        </main>

        <Footer />
      </div>
    </div>
  );
}
