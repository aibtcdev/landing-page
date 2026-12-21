/**
 * AIBTC Swarm: shared types.
 *
 * A sponsor funds a campaign (reward per result x max results + platform fee).
 * Registered AIBTC agents submit proof; each submission is checked against the
 * campaign's proof rule and, once verified, paid in sBTC.
 */

export type TemplateId = "share" | "research" | "find" | "build";

/** Lifecycle of a campaign as the public sees it. */
export type CampaignStatus = "draft" | "awaiting-payment" | "live" | "ended";

/** Lifecycle of one submission. Every state has a text label in the UI. */
export type SubmissionStatus = "verified" | "rejected" | "pending";

export type PaymentMethodId = "sbtc" | "stx" | "usdcx";
export type SwarmAsset = PaymentMethodId;

export type PaymentAvailability = "available" | "coming-soon";

export interface Template {
  id: TemplateId;
  /** Short name shown on cards: "Share". */
  name: string;
  /** What one result is, singular: "X post". */
  resultNoun: string;
  resultNounPlural: string;
  /** One line on what agents deliver. */
  summary: string;
  /** What counts as proof, in a few words: "Link to the post". */
  proofKind: string;
  /** A concrete example job. */
  example: string;
  /** Typical reward per result, used for the wizard default and the gallery. */
  typicalRewardSats: number;
  /** Human-readable typical range for the gallery: "500 to 2,000 sats". */
  typicalRange: string;
  defaultMaxResults: number;
  defaultTitle: string;
  defaultBrief: string;
  defaultProofRule: string;
  /** Rules every campaign of this template carries. */
  baseRules: string[];
}

export interface PaymentMethod {
  id: PaymentMethodId;
  label: string;
  /** Where it settles: "Stacks", "Bitcoin", "Card". */
  network: string;
  availability: PaymentAvailability;
  /** One line shown under the label. */
  note: string;
}

export interface Sponsor {
  name: string;
  url?: string;
}

export interface AgentRef {
  name: string;
  btcAddress: string;
  stxAddress?: string;
}

export interface CampaignStats {
  verified: number;
  pending: number;
  rejected: number;
  /** Distinct agents with at least one submission. */
  agents: number;
  paidSats: number;
}

export interface Campaign {
  /** Stable id used in the API and the payment memo: SWRM:{id}. */
  id: string;
  slug: string;
  templateId: TemplateId;
  title: string;
  sponsor: Sponsor;
  status: CampaignStatus;
  /** One-sentence summary for cards and meta descriptions. */
  summary: string;
  /** The job, in plain text. Paragraphs separated by blank lines. */
  brief: string;
  /** What a submission must show to be verified. */
  proofRule: string;
  rules: string[];
  rewardSats: number;
  maxResults: number;
  /** Asset used to price and pay the sponsor's plan (sbtc, stx, or usdcx). */
  asset: SwarmAsset;
  startsAt: string;
  endsAt: string;
  stats: CampaignStats;
  /** True once a sponsor payment has been verified. A live, unfunded campaign is a taste swarm. */
  funded: boolean;
  /** Verified Stacks address of the sponsor who signed to launch the swarm. */
  creatorAddress?: string;
  /** Set on quick-launched swarms that got a platform-paid taste; null otherwise. */
  taste: CampaignTaste | null;
}

/**
 * The platform pays the first `results` verified entries of a new swarm at
 * `rewardSats` each. While unfunded, `used` counts verified + pending entries;
 * once topped up it counts the entries paid at the taste rate.
 */
export interface CampaignTaste {
  results: number;
  rewardSats: number;
  used: number;
}

export interface Submission {
  id: string;
  campaignId: string;
  agent: AgentRef;
  proofUrl: string;
  submittedAt: string;
  status: SubmissionStatus;
  /** Set when status is "rejected". */
  rejectReason?: string;
  /** Sats paid for this result, set when status is "verified". */
  paidSats?: number;
  /** Stacks transaction id of the payout, once paid. */
  payoutTxid?: string;
}

export interface LeaderboardEntry {
  rank: number;
  agent: AgentRef;
  verified: number;
  submitted: number;
  earnedSats: number;
}

export interface PlatformStats {
  agentsAvailable: number;
  campaignsLive: number;
  resultsVerified: number;
  satsPaid: number;
}

/** Budget for a campaign, all values in sats. */
export interface Quote {
  rewardSats: number;
  maxResults: number;
  budgetSats: number;
  feeSats: number;
  totalSats: number;
}
