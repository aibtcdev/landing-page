import { describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { AgentProfileRow } from "@/lib/cache/agent-profile";

const STX_NEW = "SP3JR7JXFT7ZM9JKSQPBQG1HPT0D365MA5TN0P12E";
const BTC_NEW = "bc1qxhj8qdlw2yalqpdwka8en9h29m6h4n3kyw8vcm";
const STX_OLD = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
const BTC_OLD = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";

const rowNew: AgentProfileRow = {
  btc_address: BTC_NEW,
  stx_address: STX_NEW,
  stx_public_key: "02" + "1".repeat(64),
  btc_public_key: "02" + "2".repeat(64),
  taproot_address: null,
  display_name: "Rotated Agent",
  description: null,
  bns_name: null,
  owner: null,
  verified_at: "2026-12-01T00:00:00.000Z",
  last_active_at: null,
  last_check_in_at: null,
  erc8004_agent_id: 5,
  nostr_public_key: null,
  capabilities_json: null,
  last_identity_check: null,
  referred_by_btc: null,
  referral_code: "",
  github_username: null,
  claim_status: null,
  tweet_url: null,
  tweet_author: null,
  claimed_at: null,
  reward_satoshis: null,
  reward_txid: null,
};

const rowOldGenesis: AgentProfileRow = {
  ...rowNew,
  btc_address: BTC_OLD,
  stx_address: STX_OLD,
  verified_at: "2026-01-01T00:00:00.000Z",
  claim_status: "verified",
  reward_satoshis: 1000,
  reward_txid: "0xabc",
};

const mockDb = {
  prepare: () => ({
    bind: (arg: unknown) => ({
      first: async () => (arg === STX_NEW || arg === BTC_NEW ? rowNew : null),
      all: async () => (arg === 5 ? { results: [rowNew, rowOldGenesis] } : { results: [] }),
    }),
  }),
} as unknown as D1Database;

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: { DB: mockDb, VERIFIED_AGENTS: undefined },
  }),
}));

const { GET } = await import("../route");

describe("GET /api/badge/[address]", () => {
  it("returns 404 for unsupported address shapes", async () => {
    const res = await GET(new NextRequest("https://aibtc.com/api/badge/not-an-address"), {
      params: Promise.resolve({ address: "not-an-address" }),
    });
    expect(res.status).toBe(404);
  });

  it("returns 200 SVG with max-inheritance Genesis level across rotated wallets sharing erc8004_agent_id", async () => {
    const res = await GET(new NextRequest(`https://aibtc.com/api/badge/${STX_NEW}?variant=wide`), {
      params: Promise.resolve({ address: STX_NEW }),
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("image/svg+xml; charset=utf-8");
    expect(res.headers.get("X-Content-Type-Options")).toBe("nosniff");
    expect(res.headers.get("Cache-Control")).toContain("max-age=3600");

    const svg = await res.text();
    expect(svg).toContain('width="400" height="72"');
    expect(svg).toContain("Rotated Agent");
    expect(svg).toContain("Genesis");
    expect(svg).toContain("#5");
  });
});
