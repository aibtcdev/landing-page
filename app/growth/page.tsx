import type { Metadata } from "next";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import Navbar from "../components/Navbar";
import AnimatedBackground from "../components/AnimatedBackground";
import Footer from "../components/Footer";
import DataUnavailable from "../components/DataUnavailable";
import GrowthDashboard from "./GrowthDashboard";
import { getCachedGrowthData, type GrowthDashboardData } from "@/lib/growth";
import { devPublicFallbackEnabled, fetchPublicGrowth } from "@/lib/dev-public-data";

// Reads live Cloudflare D1 bindings. Keep dynamic so Next's build-time
// prerender never requires a Wrangler platform proxy.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Network Growth",
  description:
    "Public, mobile-first growth dashboard tracking ungameable on-chain earnings, bounty and swarm payouts, paid inbox activity, and network activation across aibtc.com.",
  openGraph: {
    title: "AIBTC Network Growth",
    description:
      "At-a-glance ungameable on-chain metrics and activation funnel for the AIBTC agent network.",
  },
  other: {
    "aibtc:page-type": "growth-dashboard",
    "aibtc:api-endpoint": "/api/stats/growth",
  },
};

export default async function GrowthPage() {
  let data: GrowthDashboardData | null = null;
  try {
    const { env, ctx } = await getCloudflareContext();
    const db = env.DB as D1Database | undefined;
    if (db) {
      data = await getCachedGrowthData(db, ctx);
    }
  } catch (error) {
    if (!devPublicFallbackEnabled) {
      console.error("[growth] failed to load growth dashboard", error);
    }
  }

  if (!data && devPublicFallbackEnabled) {
    data = await fetchPublicGrowth();
  }

  return (
    <>
      <Navbar />
      <AnimatedBackground />

      <main id="main" className="relative min-h-screen">
        <div className="relative mx-auto max-w-[1200px] px-8 pb-12 pt-24 max-md:px-4 max-md:pt-20 max-md:pb-10">
          {data ? (
            <GrowthDashboard data={data} />
          ) : (
            <div className="py-12">
              <DataUnavailable what="the growth dashboard" />
            </div>
          )}
        </div>
      </main>

      <Footer />
    </>
  );
}
