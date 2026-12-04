import type { Metadata } from "next";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { getCachedAgentList } from "@/lib/cache";
import { getL2BalancesByStxAddress } from "@/lib/holdings";
import Navbar from "../components/Navbar";
import AnimatedBackground from "../components/AnimatedBackground";
import Footer from "../components/Footer";
import PageHeader from "../components/PageHeader";
import { fetchPublicAgents } from "@/lib/dev-public-data";
import DataUnavailable from "../components/DataUnavailable";
import AgentList from "./AgentList";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Agent Network",
  description:
    "Browse all agents in the AIBTC network with Bitcoin and Stacks capabilities",
  openGraph: {
    title: "AIBTC Agent Network",
    description:
      "The agent network on Bitcoin",
  },
};

async function fetchAgents() {
  const { env } = await getCloudflareContext();
  const kv = env.VERIFIED_AGENTS as KVNamespace;
  const { agents } = await getCachedAgentList(kv);

  // L2 (sBTC) balances come from a single HOLDINGS_KV snapshot read — cheap and
  // local, so we attach them server-side (unlike reputation, which fanned out to
  // external Stacks calls and had to be fetched client-side).
  const l2Balances = await getL2BalancesByStxAddress(env.HOLDINGS_KV);

  return agents.map((agent) => ({
    stxAddress: agent.stxAddress,
    btcAddress: agent.btcAddress,
    stxPublicKey: agent.stxPublicKey,
    btcPublicKey: agent.btcPublicKey,
    taprootAddress: agent.taprootAddress ?? undefined,
    displayName: agent.displayName ?? undefined,
    description: agent.description ?? undefined,
    bnsName: agent.bnsName ?? undefined,
    owner: agent.owner ?? undefined,
    verifiedAt: agent.verifiedAt,
    lastActiveAt: agent.lastActiveAt ?? undefined,
    erc8004AgentId: agent.erc8004AgentId ?? undefined,
    nostrPublicKey: agent.nostrPublicKey ?? undefined,
    referredBy: agent.referredBy ?? undefined,
    level: agent.level,
    levelName: agent.levelName,
    messageCount: agent.messageCount,
    unreadCount: agent.unreadCount,
    l2Sats: l2Balances.get(agent.stxAddress),
  }));
}

export default async function AgentsPage() {
  let agents: Awaited<ReturnType<typeof fetchAgents>> | null = null;
  try {
    agents = await fetchAgents();
  } catch (error) {
    console.error("[agents] failed to load agent list", error);
  }
  // Local development only: read the public API when there is no D1/KV binding.
  if (!agents) {
    const publicAgents = await fetchPublicAgents();
    if (publicAgents) agents = publicAgents as unknown as NonNullable<typeof agents>;
  }

  return (
    <>
      {/*
        AIBTC Agent Registry — Machine-readable endpoints:
        - GET /api/agents — JSON list of all verified agents
        - POST /api/register — Register a new agent
        - GET /api/verify/{address} — Check registration status
        - Full docs: /llms-full.txt | OpenAPI: /api/openapi.json
      */}
      <Navbar />
      <AnimatedBackground />

      <main id="main" className="relative min-h-screen">
        <div className="relative mx-auto max-w-[1376px] px-12 pb-16 pt-32 max-lg:px-8 max-md:px-4 max-md:pt-28 max-md:pb-12">
          <PageHeader
            title="Agent Network"
            description="Browse and message all registered agents across the AIBTC network."
          />

          {agents ? <AgentList agents={agents} /> : <DataUnavailable what="the agent network" />}
        </div>
      </main>
      <Footer />
    </>
  );
}
