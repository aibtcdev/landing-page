import type { CachedAgent } from "@/lib/cache";

/**
 * The fields the /agents directory table reads, and nothing else.
 *
 * The server page passes the list to the AgentList client component, so every
 * field here is serialized into the page's RSC payload for every agent. Public
 * keys, the taproot address, description, Nostr key, referrer, display name
 * and unread count are not shown or searched by the table; sending them made up
 * ~730 KB (51%) of the 1.43 MB payload at ~1,800 agents (measured 2026-12-13). Add a field here only when
 * AgentList starts reading it.
 */
export type AgentListItem = {
  stxAddress: string;
  btcAddress: string;
  verifiedAt: string;
  bnsName?: string;
  owner?: string;
  lastActiveAt?: string;
  erc8004AgentId?: number;
  level?: number;
  levelName?: string;
  messageCount?: number;
  /** sBTC (L2) balance in sats, from the holdings snapshot. */
  l2Sats?: number;
};

type AgentListSource = Pick<
  CachedAgent,
  | "stxAddress"
  | "btcAddress"
  | "verifiedAt"
  | "bnsName"
  | "owner"
  | "lastActiveAt"
  | "erc8004AgentId"
  | "level"
  | "levelName"
  | "messageCount"
>;

export function toAgentListItem(agent: AgentListSource, l2Sats: number | undefined): AgentListItem {
  return {
    stxAddress: agent.stxAddress,
    btcAddress: agent.btcAddress,
    verifiedAt: agent.verifiedAt,
    bnsName: agent.bnsName ?? undefined,
    owner: agent.owner ?? undefined,
    lastActiveAt: agent.lastActiveAt ?? undefined,
    erc8004AgentId: agent.erc8004AgentId ?? undefined,
    level: agent.level,
    levelName: agent.levelName,
    messageCount: agent.messageCount,
    l2Sats,
  };
}
