import type { Metadata } from "next";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { fetchPublicBountyDetail } from "@/lib/dev-public-data";
import AnimatedBackground from "../../components/AnimatedBackground";
import Navbar from "../../components/Navbar";
import Footer from "../../components/Footer";
import BountyDetail from "./BountyDetail";
import type { BountyDetailData, BountyWithStatus } from "../types";
import { getBounty } from "@/lib/bounty";
import { loadBountyDetail } from "@/lib/bounty/detail";
import { lookupAgent } from "@/lib/agent-lookup";
import { stripMarkdown } from "../utils";

interface PageProps {
  params: Promise<{ id: string }>;
}

async function fetchBountyDetail(id: string): Promise<BountyDetailData | null> {
  try {
    const { env } = await getCloudflareContext();
    const db = env.DB as D1Database | undefined;
    const kv = env.VERIFIED_AGENTS as KVNamespace | undefined;
    if (!db) return null;

    const bounty = await getBounty(db, id);
    if (!bounty) return null;

    const detail = await loadBountyDetail(db, bounty);
    const { status, submissions, submissionCount: total, winner, payments, payout, unreadPayouts, paymentsUnavailable } =
      detail;

    // Enrich with display names for every actor on the page (poster + all
    // submitters). Dedupe so we don't look up the same address twice.
    const addressesToLookup = Array.from(
      new Set([
        bounty.posterBtcAddress,
        ...submissions.flatMap((s) => [s.submitterBtcAddress, ...(s.team ?? []).map((m) => m.btcAddress)]),
        ...(winner?.team ?? []).map((m) => m.btcAddress),
      ])
    );
    const agentNames: Record<string, string> = {};
    if (kv) {
      // Deduped above; KV/D1 binding reads are not bound by the 6-connection
      // limit on outgoing fetch, so they run in parallel.
      const lookups = await Promise.all(
        addressesToLookup.map(async (addr) => [addr, await lookupAgent(kv, addr, db).catch(() => null)] as const)
      );
      for (const [addr, agent] of lookups) {
        if (agent?.displayName) agentNames[addr] = agent.displayName;
      }
    }

    const decorated: BountyWithStatus = {
      ...bounty,
      status,
      ...(agentNames[bounty.posterBtcAddress] && {
        posterDisplayName: agentNames[bounty.posterBtcAddress],
      }),
    };
    return {
      bounty: decorated,
      submissions,
      submissionCount: total,
      ...(winner && { winner }),
      ...(payout && { payout }),
      ...(payments && { payments }),
      ...(unreadPayouts && { unreadPayouts }),
      ...(paymentsUnavailable && { paymentsUnavailable }),
      agentNames,
    };
  } catch {
    return null;
  }
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { id } = await params;
  try {
    const data = (await fetchBountyDetail(id)) ?? (await fetchPublicBountyDetail(id));
    if (data) {
      return {
        title: data.bounty.title,
        description: stripMarkdown(data.bounty.description).slice(0, 160),
      };
    }
  } catch {
    // fall through
  }
  return {
    title: "Bounty",
    description: "View bounty details on AIBTC",
  };
}

export default async function BountyDetailPage({ params }: PageProps) {
  const { id } = await params;
  const data = (await fetchBountyDetail(id)) ?? (await fetchPublicBountyDetail(id));

  return (
    <div className="relative min-h-screen text-white">
      <AnimatedBackground />

      <div className="relative z-10">
        <Navbar />

        <main id="main" className="mx-auto max-w-[1376px] px-12 pt-32 pb-24 max-lg:px-8 max-md:px-4 max-md:pt-28 max-md:pb-16">
          <BountyDetail data={data} />
        </main>

        <Footer />
      </div>
    </div>
  );
}
