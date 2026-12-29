import { describe, it, expect } from "vitest";
import {
  computeDeltaPct,
  makeWindowedMetric,
  build30DaySeries,
  getGrowthDashboardData,
} from "../reads";

const FIXED_NOW = Date.UTC(2026, 11, 29, 15, 0, 0); // 2026-12-29T15:00:00.000Z

function makeMockDb(
  handlers: {
    match: (sql: string) => boolean;
    first?: unknown;
    all?: unknown[];
    throwError?: boolean;
  }[],
  seenSql?: string[]
) {
  return {
    prepare: (sql: string) => {
      seenSql?.push(sql);
      const execFirst = async () => {
        const h = handlers.find((x) => x.match(sql));
        if (h?.throwError) throw new Error("table missing");
        return h?.first ?? null;
      };
      const execAll = async () => {
        const h = handlers.find((x) => x.match(sql));
        if (h?.throwError) throw new Error("table missing");
        return { results: h?.all ?? [] };
      };
      return {
        first: execFirst,
        all: execAll,
        bind: (..._args: unknown[]) => ({
          first: execFirst,
          all: execAll,
        }),
      };
    },
  } as unknown as D1Database;
}

describe("computeDeltaPct", () => {
  it("computes rounded 1-decimal percentage change", () => {
    expect(computeDeltaPct(150, 100)).toBe(50);
    expect(computeDeltaPct(75, 100)).toBe(-25);
    expect(computeDeltaPct(110.5, 100)).toBe(10.5);
    expect(computeDeltaPct(1, 3)).toBe(-66.7);
  });

  it("returns null when prior is zero or negative", () => {
    expect(computeDeltaPct(10, 0)).toBeNull();
    expect(computeDeltaPct(0, 0)).toBeNull();
    expect(computeDeltaPct(10, -5)).toBeNull();
  });
});

describe("makeWindowedMetric", () => {
  it("attaches deltas for 24h, 7d, and 30d windows", () => {
    expect(makeWindowedMetric(18, 12, 120, 80, 300, 300, 900)).toEqual({
      current24h: 18,
      prior24h: 12,
      delta24hPct: 50,
      current7d: 120,
      prior7d: 80,
      delta7dPct: 50,
      current30d: 300,
      prior30d: 300,
      delta30dPct: 0,
      lifetime: 900,
    });
  });
});

describe("build30DaySeries", () => {
  it("returns 30 consecutive UTC buckets ending on nowMs date, zero-filled", () => {
    const series = build30DaySeries(
      FIXED_NOW,
      [{ date: "2026-12-29", earnings_usd: 42.5, earning_agents: 3 }],
      [{ date: "2026-12-28", paid_messages: 12 }],
      [{ date: "2026-11-30", new_agents: 5 }]
    );

    expect(series).toHaveLength(30);
    expect(series[0].date).toBe("2026-11-30");
    expect(series[0].newAgents).toBe(5);
    expect(series[28].date).toBe("2026-12-28");
    expect(series[28].paidMessages).toBe(12);
    expect(series[29]).toEqual({
      date: "2026-12-29",
      earningsUsd: 42.5,
      earningAgents: 3,
      paidMessages: 0,
      newAgents: 0,
    });
    expect(series[10]).toEqual({
      date: "2026-12-10",
      earningsUsd: 0,
      earningAgents: 0,
      paidMessages: 0,
      newAgents: 0,
    });
  });
});

describe("getGrowthDashboardData", () => {
  it("aggregates populated metrics across all sections", async () => {
    const seenSql: string[] = [];
    const db = makeMockDb([
      {
        match: (s) => s.includes("usd_7d"),
        first: {
          usd_24h: 40,
          usd_prev_24h: 20,
          usd_7d: 250,
          usd_prev_7d: 200,
          usd_30d: 900,
          usd_prev_30d: 600,
          usd_life: 2400,
          agents_7d: 10,
          agents_prev_7d: 8,
          agents_30d: 22,
          agents_prev_30d: 15,
          agents_life: 45,
          payers_7d: 7,
          payers_prev_7d: 5,
          payers_30d: 18,
          payers_prev_30d: 12,
          payers_life: 39,
          payouts_7d: 30,
          payouts_prev_7d: 20,
          payouts_30d: 110,
          payouts_prev_30d: 80,
          payouts_life: 340,
        },
      },
      {
        match: (s) => s.includes("excluded_30d"),
        first: { excluded_30d: 15, excluded_life: 120 },
      },
      {
        match: (s) => s.includes("GROUP BY source_class"),
        all: [
          { source_class: "bounty", total_usd: 600 },
          { source_class: "inbox_message", total_usd: 300 },
        ],
      },
      {
        match: (s) => s.includes("earning_agents"),
        all: [{ date: "2026-12-29", earnings_usd: 100, earning_agents: 4 }],
      },
      {
        match: (s) => s.includes("FROM bounties"),
        first: {
          paid_7d: 3,
          paid_prev_7d: 2,
          paid_30d: 9,
          paid_prev_30d: 6,
          paid_life: 25,
          sats_7d: 150000,
          sats_prev_7d: 100000,
          sats_30d: 450000,
          sats_prev_30d: 300000,
          sats_life: 1200000,
          open_count: 4,
          open_sats: 200000,
        },
      },
      {
        match: (s) => s.includes("FROM bounty_submissions"),
        first: { sub_7d: 14, sub_30d: 40, sub_life: 110 },
      },
      {
        match: (s) => s.includes("funded_7d"),
        first: {
          funded_7d: 2,
          funded_prev_7d: 1,
          funded_30d: 5,
          funded_prev_30d: 2,
          funded_life: 8,
          sats_7d: 100000,
          sats_prev_7d: 50000,
          sats_30d: 250000,
          sats_prev_30d: 100000,
          sats_life: 400000,
          live_count: 3,
        },
      },
      {
        match: (s) => s.includes("FROM submissions"),
        first: {
          payouts_7d: 18,
          payouts_prev_7d: 10,
          payouts_30d: 50,
          payouts_prev_30d: 25,
          payouts_life: 90,
          sats_7d: 36000,
          sats_prev_7d: 20000,
          sats_30d: 100000,
          sats_prev_30d: 50000,
          sats_life: 180000,
        },
      },
      {
        match: (s) => s.includes("senders_7d"),
        first: {
          msg_7d: 40,
          msg_prev_7d: 32,
          msg_30d: 150,
          msg_prev_30d: 100,
          sats_7d: 4000,
          sats_prev_7d: 3200,
          sats_30d: 15000,
          sats_prev_30d: 10000,
          senders_7d: 11,
          senders_30d: 26,
        },
      },
      {
        match: (s) => s.includes("FROM agent_inbox_stats"),
        first: { received_life: 500, replies_life: 210 },
      },
      {
        match: (s) => s.includes("paid_messages"),
        all: [{ date: "2026-12-29", paid_messages: 9 }],
      },
      {
        match: (s) => s.includes("FROM swaps"),
        first: {
          swaps_7d: 12,
          swaps_prev_7d: 8,
          swaps_30d: 45,
          swaps_prev_30d: 30,
          swaps_life: 190,
          traders_7d: 5,
          traders_30d: 14,
        },
      },
      {
        match: (s) => s.includes("onchain_ids"),
        first: {
          reg_7d: 20,
          reg_prev_7d: 10,
          reg_30d: 75,
          reg_prev_30d: 50,
          reg_life: 320,
          onchain_ids: 95,
          vouched: 60,
          active_24h: 48,
          active_7d: 85,
          active_30d: 160,
          checkins_24h: 42,
          checkins_7d: 78,
        },
      },
      {
        match: (s) => s.includes("new_agents"),
        all: [{ date: "2026-12-29", new_agents: 4 }],
      },
      {
        match: (s) => s.includes("FROM claims"),
        first: {
          gen_7d: 12,
          gen_prev_7d: 8,
          gen_30d: 40,
          gen_prev_30d: 25,
          gen_life: 180,
        },
      },
      {
        match: (s) => s.includes("LEFT JOIN agents a"),
        all: [
          {
            stx_address: "SP123",
            btc_address: "bc1q123",
            display_name: "Alpha Agent",
            bns_name: "alpha.btc",
            erc8004_agent_id: 12,
            earnings_total_usd: 1250,
            unique_payers: 9,
            latest_at: 1700000000,
          },
        ],
      },
      {
        match: (s) => s.includes("LEFT JOIN submissions"),
        all: [
          { slug: "live-swarm-1", title: "Live 1", reward_sats: 1000, max_results: 20, pending: 7, verified: 3 },
          { slug: "live-swarm-2", title: "Live 2", reward_sats: 1000, max_results: 20, pending: 5, verified: 1 },
          { slug: "live-swarm-3", title: "Live 3", reward_sats: 1000, max_results: 20, pending: 4, verified: 0 },
          { slug: "live-swarm-4", title: "Live 4", reward_sats: 1000, max_results: 20, pending: 2, verified: 0 },
          { slug: "live-swarm-5", title: "Live 5", reward_sats: 1000, max_results: 20, pending: 6, verified: 0 },
        ],
      },
    ], seenSql);

    const data = await getGrowthDashboardData(db, FIXED_NOW);
    expect(data.generatedAt).toBe("2026-12-29T15:00:00.000Z");
    expect(data.dataSource).toBe("d1");
    // Pending total sums ALL live swarms (including #5), while display list caps at 4
    expect(data.pulse.liveSwarmsPending).toBe(24);
    expect(data.pulse.liveSwarms).toHaveLength(4);
    expect(seenSql.some((s) => s.includes("opens_at IS NULL OR opens_at <="))).toBe(true);
    expect(seenSql.some((s) => s.includes("ends_at IS NULL OR ends_at >"))).toBe(true);
    expect(data.topEarners).toEqual([
      {
        stxAddress: "SP123",
        btcAddress: "bc1q123",
        displayName: "Alpha Agent",
        bnsName: "alpha.btc",
        earningsUsd: 1250,
        uniquePayers: 9,
      },
    ]);
    expect(data.ungameable.verifiedEarningsUsd.current24h).toBe(40);
    expect(data.ungameable.verifiedEarningsUsd.delta24hPct).toBe(100);
    expect(data.ungameable.verifiedEarningsUsd.current7d).toBe(250);
    expect(data.ungameable.verifiedEarningsUsd.delta7dPct).toBe(25);
    expect(data.ungameable.verifiedEarningsUsd.delta30dPct).toBe(50);
    expect(data.ungameable.excludedVolumeUsd).toEqual({ last30d: 15, lifetime: 120 });
    expect(data.ungameable.bySourceClass30d).toEqual([
      { sourceClass: "bounty", totalUsd: 600 },
      { sourceClass: "inbox_message", totalUsd: 300 },
    ]);
    expect(data.markets.bounties.openCount).toBe(4);
    expect(data.markets.swarms.liveCampaigns).toBe(3);
    expect(data.markets.inbox.paidSats.lifetime).toBe(50000);
    expect(data.markets.inbox.repliesLifetime).toBe(210);
    expect(data.markets.swaps.confirmedSwaps.lifetime).toBe(190);
    expect(data.network.registeredAgents.lifetime).toBe(320);
    expect(data.network.activeAgents24h).toBe(48);
    expect(data.network.genesisAgents.lifetime).toBe(180);
    expect(data.series30d).toHaveLength(30);
    expect(data.series30d[29]).toEqual({
      date: "2026-12-29",
      earningsUsd: 100,
      earningAgents: 4,
      paidMessages: 9,
      newAgents: 4,
    });
  });

  it("defaults cleanly when DB is empty and tolerates missing swarm tables", async () => {
    const db = makeMockDb([
      { match: (s) => s.includes("FROM campaigns"), throwError: true },
      { match: (s) => s.includes("FROM submissions"), throwError: true },
    ]);

    const data = await getGrowthDashboardData(db, FIXED_NOW);
    expect(data.ungameable.verifiedEarningsUsd.lifetime).toBe(0);
    expect(data.ungameable.verifiedEarningsUsd.delta7dPct).toBeNull();
    expect(data.markets.swarms.fundedCampaigns.lifetime).toBe(0);
    expect(data.markets.swarms.verifiedPayouts.lifetime).toBe(0);
    expect(data.markets.swarms.liveCampaigns).toBe(0);
    expect(data.series30d).toHaveLength(30);
    expect(data.series30d.every((b) => b.earningsUsd === 0 && b.paidMessages === 0 && b.newAgents === 0)).toBe(
      true
    );
  });
});
