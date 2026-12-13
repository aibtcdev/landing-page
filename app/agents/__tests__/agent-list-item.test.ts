import { describe, expect, it } from "vitest";
import type { CachedAgent } from "@/lib/cache";
import { toAgentListItem } from "../agent-list-item";

const cached: CachedAgent = {
  stxAddress: "SPLISTITEMFIXTURE",
  btcAddress: "bc1qlistitemfixture",
  stxPublicKey: "02".padEnd(66, "a"),
  btcPublicKey: "03".padEnd(66, "b"),
  taprootAddress: "bc1plistitemfixture",
  displayName: "Fixture Agent",
  description: "x".repeat(500),
  bnsName: "fixture.btc",
  owner: "fixture_owner",
  verifiedAt: "2026-11-01T00:00:00Z",
  lastActiveAt: "2026-12-01T00:00:00Z",
  erc8004AgentId: 42,
  nostrPublicKey: "npubfixture",
  lastIdentityCheck: "2026-12-01T00:00:00Z",
  referredBy: "bc1qreferrerfixture",
  githubUsername: "fixture-gh",
  level: 2,
  levelName: "Genesis",
  messageCount: 7,
  unreadCount: 3,
};

describe("toAgentListItem", () => {
  it("keeps only the fields the directory table reads", () => {
    const item = toAgentListItem(cached, 1234);
    expect(Object.keys(item).sort()).toEqual(
      [
        "btcAddress",
        "bnsName",
        "erc8004AgentId",
        "l2Sats",
        "lastActiveAt",
        "level",
        "levelName",
        "messageCount",
        "owner",
        "stxAddress",
        "verifiedAt",
      ].sort()
    );
    expect(item).toMatchObject({ btcAddress: cached.btcAddress, owner: "fixture_owner", l2Sats: 1234 });
  });

  it("does not serialize keys, description, Nostr key, referrer or unread count", () => {
    const json = JSON.stringify(toAgentListItem(cached, undefined));
    for (const value of [
      cached.stxPublicKey,
      cached.btcPublicKey,
      cached.taprootAddress,
      cached.description,
      cached.nostrPublicKey,
      cached.referredBy,
      cached.githubUsername,
    ]) {
      expect(json).not.toContain(value as string);
    }
    expect(json).not.toContain("unreadCount");
  });

  it("turns nullable cache fields into absent props", () => {
    const item = toAgentListItem(
      { ...cached, bnsName: null, owner: null, lastActiveAt: null, erc8004AgentId: null },
      undefined
    );
    expect(item.bnsName).toBeUndefined();
    expect(item.owner).toBeUndefined();
    expect(item.lastActiveAt).toBeUndefined();
    expect(item.erc8004AgentId).toBeUndefined();
  });
});
