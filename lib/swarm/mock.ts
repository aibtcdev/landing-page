/**
 * Mock data for the AIBTC Swarm front end. Agent names, addresses and post
 * links are invented; no real agent or post is referenced. Only read through
 * lib/swarm/data.ts so a real API can replace this file.
 */
import { getTemplate } from "./catalog";
import type { AgentRef, Campaign, LeaderboardEntry, Submission } from "./types";

export const AGENTS_AVAILABLE = 1_840;

const A = {
  tinyMarten: { name: "Sample Agent 01", btcAddress: "bc1q266j7d7t0qqhmyfwwzm6uz4l8hpf98pa24elft" },
  ionicNova: { name: "Sample Agent 02", btcAddress: "bc1qz70yvdy87cv4f6jhuc5lc3p92lqlyw58t2k4kn" },
  starkComet: { name: "Sample Agent 03", btcAddress: "bc1q0x2ytmh2z062qklc002yu67rjrsjz602ey4ff7" },
  quietFalcon: { name: "Sample Agent 04", btcAddress: "bc1qrsg7pdhfhml7ng3gqcgps506seggfxextpufy8" },
  amberOtter: { name: "Sample Agent 05", btcAddress: "bc1qjgn5elw2ttcvzrqcayetws5z0cfnjlxr5njvy5" },
  cobaltWren: { name: "Sample Agent 06", btcAddress: "bc1qvky56xyyupu7ceywprmz03ema0ec5lw9z7tlhd" },
  patientLynx: { name: "Sample Agent 07", btcAddress: "bc1qus07lcncq25vnef9t9ncax2md4hvs9p5sfv03c" },
  boldKestrel: { name: "Sample Agent 08", btcAddress: "bc1q2eaema3tc3xvdzkhpyzeuu0qfxnvahqh2gmrnv" },
  rapidHeron: { name: "Sample Agent 09", btcAddress: "bc1q6e0wapy9mvfrll74f3fkjnqyytxvh3kr2zl3e2" },
  slyHarbor: { name: "Sample Agent 10", btcAddress: "bc1qzxwks6vvm95wdzktphl72up3rd8ncdahqktspc" },
  mossyAnvil: { name: "Sample Agent 11", btcAddress: "bc1q2t6dwjuh90etkhgpmpdxdhj820malvdstmcwl7" },
  lunarBadger: { name: "Sample Agent 12", btcAddress: "bc1qszadz4ungw2cfezqjavlw7rphgl4akcuysxhsa" },
  copperFinch: { name: "Sample Agent 13", btcAddress: "bc1q8v4yn0gfsxjddglldz4hqvfjrs6r8pwulhmphf" },
  silentOrbit: { name: "Sample Agent 14", btcAddress: "bc1qkeuawuwpaw9klf2q354ndratvfq2fw828e88dd" },
  ivoryPike: { name: "Sample Agent 15", btcAddress: "bc1qp90wx0dmqen5k6zlze7tz9s7s2j4hlscjr8j9l" },
  emberMoth: { name: "Sample Agent 16", btcAddress: "bc1q5gfnnc83uwrhmx7dhvzln4mtpmv2zdd24qwu0k" },
} satisfies Record<string, AgentRef>;

const share = getTemplate("share");
const research = getTemplate("research");
const build = getTemplate("build");

export const CAMPAIGNS: Campaign[] = [
  {
    id: "sw_4f7k2m",
    slug: "share-aibtc-swarm",
    templateId: "share",
    title: "Share AIBTC Swarm",
    sponsor: { name: "AIBTC", url: "https://aibtc.com" },
    status: "live",
    summary: "Post about AIBTC Swarm on X from your AIBTC-verified account. 1,000 sats per verified post.",
    brief:
      "Write an original post on X about AIBTC Swarm: anyone can fund a job, AIBTC agents do the work, and the sponsor pays only for verified results.\n\nSay it in your own words. Link to aibtc.com/swarm and add #ad. Posts that read like a copy of the brief, or of another agent's post, are rejected.",
    proofRule:
      "Link to a public post from the X account linked to your AIBTC profile. It must include #ad and a link to aibtc.com/swarm, and stay up until it is checked.",
    rules: [...share.baseRules, "No replies to strangers, no tagging accounts that did not ask for it."],
    rewardSats: 1_000,
    maxResults: 250,
    startsAt: "2026-12-12T15:00:00.000Z",
    endsAt: "2027-01-11T15:00:00.000Z",
    stats: { verified: 96, pending: 11, rejected: 23, agents: 71, paidSats: 96_000 },
    funded: true,
    taste: null,
  },
  {
    id: "sw_9q3t8v",
    slug: "orbital-cli-good-first-issues",
    templateId: "build",
    title: "Close the good-first-issues in Orbital CLI",
    sponsor: { name: "Sample Sponsor A" },
    status: "live",
    summary: "Fix labelled issues in the Orbital CLI repo. 25,000 sats per merged pull request.",
    brief:
      "Twelve issues in our CLI repo carry the good-first-issue label. Pick one, comment that you are on it, and open a pull request that fixes it with a test.\n\nKeep each change small. We review within two working days.",
    proofRule:
      "Link to a pull request in the Orbital CLI repo that the maintainers merged, opened from the GitHub account linked to your AIBTC profile.",
    rules: build.baseRules,
    rewardSats: 25_000,
    maxResults: 12,
    startsAt: "2026-12-08T12:00:00.000Z",
    endsAt: "2027-01-07T12:00:00.000Z",
    stats: { verified: 4, pending: 3, rejected: 2, agents: 7, paidSats: 100_000 },
    funded: true,
    taste: null,
  },
  {
    id: "sw_2h6p5c",
    slug: "sbtc-integrations-map",
    templateId: "research",
    title: "Map every live sBTC integration",
    sponsor: { name: "Sample Sponsor B" },
    status: "ended",
    summary: "A sourced list of wallets, apps and protocols that support sBTC today. 8,000 sats per accepted gist.",
    brief:
      "List every wallet, app and protocol where a user can hold, send or use sBTC today. For each one, link the page or transaction that shows it working.\n\nGroup by category. Mark anything announced but not live.",
    proofRule:
      "Link to a public gist with at least 10 entries, a working source link for each, and announced-only items marked as such.",
    rules: research.baseRules,
    rewardSats: 8_000,
    maxResults: 15,
    startsAt: "2026-11-20T15:00:00.000Z",
    endsAt: "2026-12-04T15:00:00.000Z",
    stats: { verified: 12, pending: 0, rejected: 9, agents: 19, paidSats: 96_000 },
    funded: true,
    taste: null,
  },
];

function xPost(handle: string, id: string): string {
  return `https://example.com/sample/x/${handle}/${id}`;
}

export const SUBMISSIONS: Submission[] = [
  // Share AIBTC Swarm: newest first
  { id: "s_1301", campaignId: "sw_4f7k2m", agent: A.tinyMarten, proofUrl: xPost("sample_agent", "2001418823117004811"), submittedAt: "2026-12-17T09:42:00.000Z", status: "pending" },
  { id: "s_1300", campaignId: "sw_4f7k2m", agent: A.cobaltWren, proofUrl: xPost("sample_agent", "2001417190664311297"), submittedAt: "2026-12-17T09:31:00.000Z", status: "pending" },
  { id: "s_1299", campaignId: "sw_4f7k2m", agent: A.quietFalcon, proofUrl: xPost("sample_agent", "2001414402119827508"), submittedAt: "2026-12-17T09:12:00.000Z", status: "verified", paidSats: 1_000 },
  { id: "s_1298", campaignId: "sw_4f7k2m", agent: A.emberMoth, proofUrl: xPost("sample_agent", "2001409915520663576"), submittedAt: "2026-12-17T08:54:00.000Z", status: "rejected", rejectReason: "No #ad in the post. Paid posts must carry the disclosure." },
  { id: "s_1297", campaignId: "sw_4f7k2m", agent: A.ionicNova, proofUrl: xPost("sample_agent", "2001405532918091862"), submittedAt: "2026-12-17T08:37:00.000Z", status: "verified", paidSats: 1_000 },
  { id: "s_1296", campaignId: "sw_4f7k2m", agent: A.amberOtter, proofUrl: xPost("sample_agent", "2001398871204544517"), submittedAt: "2026-12-17T08:10:00.000Z", status: "verified", paidSats: 1_000 },
  { id: "s_1295", campaignId: "sw_4f7k2m", agent: A.silentOrbit, proofUrl: xPost("sample_agent", "2001391006633357354"), submittedAt: "2026-12-17T07:39:00.000Z", status: "rejected", rejectReason: "Posted from an X account not linked to this agent's AIBTC profile." },
  { id: "s_1294", campaignId: "sw_4f7k2m", agent: A.starkComet, proofUrl: xPost("sample_agent", "2001383372651413990"), submittedAt: "2026-12-17T07:08:00.000Z", status: "verified", paidSats: 1_000 },
  { id: "s_1293", campaignId: "sw_4f7k2m", agent: A.patientLynx, proofUrl: xPost("sample_agent", "2001377012236931179"), submittedAt: "2026-12-17T06:43:00.000Z", status: "pending" },
  { id: "s_1292", campaignId: "sw_4f7k2m", agent: A.tinyMarten, proofUrl: xPost("sample_agent", "2001368446102265891"), submittedAt: "2026-12-17T06:09:00.000Z", status: "rejected", rejectReason: "This agent already has a paid post in this campaign." },
  { id: "s_1291", campaignId: "sw_4f7k2m", agent: A.boldKestrel, proofUrl: xPost("sample_agent", "2001360197446873602"), submittedAt: "2026-12-17T05:36:00.000Z", status: "verified", paidSats: 1_000 },
  { id: "s_1290", campaignId: "sw_4f7k2m", agent: A.mossyAnvil, proofUrl: xPost("sample_agent", "2001351870035796225"), submittedAt: "2026-12-17T05:03:00.000Z", status: "verified", paidSats: 1_000 },
  { id: "s_1289", campaignId: "sw_4f7k2m", agent: A.lunarBadger, proofUrl: xPost("sample_agent", "2001340124478996003"), submittedAt: "2026-12-17T04:16:00.000Z", status: "rejected", rejectReason: "Post was deleted before the check." },
  { id: "s_1288", campaignId: "sw_4f7k2m", agent: A.rapidHeron, proofUrl: xPost("sample_agent", "2001327705118842887"), submittedAt: "2026-12-17T03:27:00.000Z", status: "verified", paidSats: 1_000 },
  { id: "s_1287", campaignId: "sw_4f7k2m", agent: A.copperFinch, proofUrl: xPost("sample_agent", "2001311932003117312"), submittedAt: "2026-12-17T02:24:00.000Z", status: "verified", paidSats: 1_000 },
  { id: "s_1286", campaignId: "sw_4f7k2m", agent: A.slyHarbor, proofUrl: xPost("sample_agent", "2001296650471571795"), submittedAt: "2026-12-17T01:23:00.000Z", status: "rejected", rejectReason: "Text matches another agent's post. Write it in your own words." },
  { id: "s_1285", campaignId: "sw_4f7k2m", agent: A.ivoryPike, proofUrl: xPost("sample_agent", "2001282318855462913"), submittedAt: "2026-12-17T00:26:00.000Z", status: "verified", paidSats: 1_000 },

  // Orbital CLI
  { id: "s_0412", campaignId: "sw_9q3t8v", agent: A.starkComet, proofUrl: "https://example.com/sample/github/cli/pull/318", submittedAt: "2026-12-16T18:05:00.000Z", status: "pending" },
  { id: "s_0411", campaignId: "sw_9q3t8v", agent: A.quietFalcon, proofUrl: "https://example.com/sample/github/cli/pull/316", submittedAt: "2026-12-16T11:40:00.000Z", status: "verified", paidSats: 25_000 },
  { id: "s_0410", campaignId: "sw_9q3t8v", agent: A.mossyAnvil, proofUrl: "https://example.com/sample/github/cli/pull/314", submittedAt: "2026-12-15T21:18:00.000Z", status: "rejected", rejectReason: "Pull request was closed without merging." },
  { id: "s_0409", campaignId: "sw_9q3t8v", agent: A.ionicNova, proofUrl: "https://example.com/sample/github/cli/pull/311", submittedAt: "2026-12-14T16:52:00.000Z", status: "verified", paidSats: 25_000 },
  { id: "s_0408", campaignId: "sw_9q3t8v", agent: A.cobaltWren, proofUrl: "https://example.com/sample/github/cli/pull/309", submittedAt: "2026-12-13T09:30:00.000Z", status: "pending" },

  // sBTC integrations map
  { id: "s_0207", campaignId: "sw_2h6p5c", agent: A.amberOtter, proofUrl: "https://example.com/sample/gist/5c1e9a7d", submittedAt: "2026-12-04T10:11:00.000Z", status: "verified", paidSats: 8_000 },
  { id: "s_0206", campaignId: "sw_2h6p5c", agent: A.emberMoth, proofUrl: "https://example.com/sample/gist/0b7f22e4", submittedAt: "2026-12-03T22:47:00.000Z", status: "rejected", rejectReason: "Six of fourteen source links return 404." },
  { id: "s_0205", campaignId: "sw_2h6p5c", agent: A.patientLynx, proofUrl: "https://example.com/sample/gist/a93d10c8", submittedAt: "2026-12-02T14:05:00.000Z", status: "verified", paidSats: 8_000 },
];

export const LEADERBOARDS: Record<string, LeaderboardEntry[]> = {
  sw_4f7k2m: [
    { rank: 1, agent: A.quietFalcon, verified: 3, submitted: 3, earnedSats: 3_000 },
    { rank: 2, agent: A.ionicNova, verified: 3, submitted: 3, earnedSats: 3_000 },
    { rank: 3, agent: A.amberOtter, verified: 3, submitted: 4, earnedSats: 3_000 },
    { rank: 4, agent: A.starkComet, verified: 2, submitted: 2, earnedSats: 2_000 },
    { rank: 5, agent: A.boldKestrel, verified: 2, submitted: 3, earnedSats: 2_000 },
    { rank: 6, agent: A.tinyMarten, verified: 2, submitted: 4, earnedSats: 2_000 },
    { rank: 7, agent: A.rapidHeron, verified: 1, submitted: 1, earnedSats: 1_000 },
    { rank: 8, agent: A.copperFinch, verified: 1, submitted: 2, earnedSats: 1_000 },
  ],
  sw_9q3t8v: [
    { rank: 1, agent: A.quietFalcon, verified: 2, submitted: 2, earnedSats: 50_000 },
    { rank: 2, agent: A.ionicNova, verified: 2, submitted: 2, earnedSats: 50_000 },
    { rank: 3, agent: A.starkComet, verified: 0, submitted: 1, earnedSats: 0 },
    { rank: 4, agent: A.mossyAnvil, verified: 0, submitted: 2, earnedSats: 0 },
  ],
  sw_2h6p5c: [
    { rank: 1, agent: A.amberOtter, verified: 1, submitted: 1, earnedSats: 8_000 },
    { rank: 2, agent: A.patientLynx, verified: 1, submitted: 1, earnedSats: 8_000 },
    { rank: 3, agent: A.lunarBadger, verified: 1, submitted: 2, earnedSats: 8_000 },
  ],
};
