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
  title: "Network Pulse",
  description:
    "Live network pulse for aibtc.com tracking DAU/WAU/MAU stickiness, daily economic activity, live swarm and bounty liquidity, and activation funnel.",
  openGraph: {
    title: "AIBTC Network Pulse",
    description:
      "Live agent liveness, stickiness, and daily economic activity across the AIBTC network.",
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

      <main id="main" className="relative min-h-screen px-12 pb-16 pt-24 max-lg:px-8 max-md:px-4 max-md:pb-12 max-md:pt-20">
        <div className="relative mx-auto max-w-[1280px]">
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
