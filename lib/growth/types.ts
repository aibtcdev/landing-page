export type GrowthWindow = "7d" | "30d" | "lifetime";

export interface WindowedMetric {
  current24h: number;
  prior24h: number;
  delta24hPct: number | null;
  current7d: number;
  prior7d: number;
  delta7dPct: number | null;
  current30d: number;
  prior30d: number;
  delta30dPct: number | null;
  lifetime: number;
}

export interface DailyGrowthBucket {
  /** UTC calendar date in YYYY-MM-DD format. */
  date: string;
  earningsUsd: number;
  earningAgents: number;
  paidMessages: number;
  newAgents: number;
}

export interface GrowthSourceBreakdown {
  sourceClass: string;
  totalUsd: number;
}

export interface TopEarnerEntry {
  stxAddress: string;
  btcAddress: string | null;
  displayName: string | null;
  bnsName: string | null;
  earningsUsd: number;
  uniquePayers: number;
}

export interface LiveSwarmPulse {
  slug: string;
  title: string;
  rewardSats: number;
  maxResults: number;
  pending: number;
  verified: number;
}

export interface PulseEvent {
  kind: "registration" | "message" | "bounty_paid" | "swarm_payout";
  label: string;
  detail: string;
  timestamp: string;
  href?: string;
}

export interface GrowthDashboardData {
  generatedAt: string;
  dataSource?: "d1" | "public-preview";
  pulse: {
    liveSwarms: LiveSwarmPulse[];
    liveSwarmsPending: number;
    recentEvents: PulseEvent[];
  };
  ungameable: {
    verifiedEarningsUsd: WindowedMetric;
    earningAgents: WindowedMetric;
    uniquePayers: WindowedMetric;
    verifiedPayouts: WindowedMetric;
    excludedVolumeUsd: {
      last30d: number;
      lifetime: number;
    };
    bySourceClass30d: GrowthSourceBreakdown[];
  };
  topEarners: TopEarnerEntry[];
  markets: {
    bounties: {
      paidCount: WindowedMetric;
      paidSats: WindowedMetric;
      openCount: number;
      openRewardSats: number;
      submissions7d: number;
      submissions30d: number;
      submissionsLifetime: number;
    };
    swarms: {
      fundedCampaigns: WindowedMetric;
      fundedSats: WindowedMetric;
      verifiedPayouts: WindowedMetric;
      verifiedPayoutSats: WindowedMetric;
      liveCampaigns: number;
    };
    inbox: {
      paidMessages: WindowedMetric;
      paidSats: WindowedMetric;
      uniqueSenders7d: number;
      uniqueSenders30d: number;
      repliesLifetime: number;
    };
    swaps: {
      confirmedSwaps: WindowedMetric;
      activeTraders7d: number;
      activeTraders30d: number;
    };
  };
  network: {
    registeredAgents: WindowedMetric;
    genesisAgents: WindowedMetric;
    onchainIdentities: number;
    vouchedAgents: number;
    activeAgents24h: number;
    activeAgents7d: number;
    activeAgents30d: number;
    checkIns24h: number;
    checkIns7d: number;
  };
  series30d: DailyGrowthBucket[];
}
