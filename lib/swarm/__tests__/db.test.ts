/** D1 queries for Swarm campaigns, submissions, payouts, and edits against SQLite. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  dbCreateCampaign,
  dbEnteredCampaignIds,
  dbGetCampaign,
  dbInsertSubmission,
  dbLeaderboard,
  dbPayoutTarget,
  dbRecordPayout,
  dbReviewSubmission,
  dbUpdateCampaign,
  type NewCampaign,
} from "../db";
import { sqliteD1 } from "./d1-sqlite";

const NOW = new Date("2026-12-18T10:00:00.000Z");

let db: D1Database;
beforeEach(() => {
  // Campaign status is read against the clock, so pin it: these campaigns end 7 days after NOW.
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
  ({ db } = sqliteD1());
});
afterEach(() => {
  vi.useRealTimers();
});
const CREATOR = "SP000000000000000000002Q6VF78";

const baseInput: NewCampaign = {
  templateId: "share",
  title: "Announce AIBTC Swarm on X",
  sponsorName: "Acme",
  brief: "Write one original post on X about AIBTC Swarm.\n\nKeep it concise.",
  proofRule: "Link to a public X post with #ad.",
  durationDays: 7,
  rewardSats: 1_000,
  maxResults: 2,
  paymentMethod: "sbtc",
  creatorAddress: CREATOR,
};

let n = 0;
async function submit(campaignId: string, checkCapacity = true) {
  n++;
  const r = await dbInsertSubmission(
    db,
    {
      campaignId,
      agentName: `agent${n}`,
      agentBtc: `bc1qagent${n}`,
      agentStx: `SPAGENT${n}`,
      proofUrl: `https://x.com/a${n}/status/${100000 + n}`,
      proofKey: `x.com/a${n}/status/${100000 + n}`,
      signature: "sig",
      signedAt: NOW.toISOString(),
    },
    { checkCapacity, now: NOW }
  );
  if (!r.ok) throw new Error(r.reason);
  return r.submission.id;
}

describe("dbCreateCampaign", () => {
  it("launches live immediately with creatorAddress and clean title slugs", async () => {
    const first = await dbCreateCampaign(db, baseInput, NOW);
    expect(first.campaign).toMatchObject({
      status: "live",
      slug: "announce-aibtc-swarm-on-x",
      creatorAddress: CREATOR,
      rules: [],
    });
    expect(Date.parse(first.campaign.endsAt) - Date.parse(first.campaign.startsAt)).toBe(7 * 86_400_000);
    expect(first.manageToken).toMatch(/^swm_[a-z0-9]{32}$/);

    const second = await dbCreateCampaign(db, baseInput, NOW);
    expect(second.campaign.slug).toMatch(/^announce-aibtc-swarm-on-x-[a-z0-9]{4}$/);

    const reserved = await dbCreateCampaign(db, { ...baseInput, title: "New" }, NOW);
    expect(reserved.campaign.slug).toMatch(/^new-[a-z0-9]{4}$/);
  });
});

describe("submissions, review, and direct payouts", () => {
  it("enforces atomic capacity, duplicate agent, and duplicate proof checks", async () => {
    const { campaign } = await dbCreateCampaign(db, baseInput, NOW);
    const s1 = await submit(campaign.id);
    expect(s1).toMatch(/^sws_/);

    const dupAgent = await dbInsertSubmission(
      db,
      {
        campaignId: campaign.id,
        agentName: "agent-dup",
        agentBtc: `bc1qagent${n}`,
        agentStx: "SPDUP",
        proofUrl: "https://x.com/dup/status/999991",
        proofKey: "x.com/dup/status/999991",
        signature: "sig",
        signedAt: NOW.toISOString(),
      },
      { now: NOW }
    );
    expect(dupAgent).toEqual({ ok: false, reason: "duplicate-agent" });

    await submit(campaign.id);
    const full = await dbInsertSubmission(
      db,
      {
        campaignId: campaign.id,
        agentName: "agent-extra",
        agentBtc: "bc1qextra",
        agentStx: "SPEXTRA",
        proofUrl: "https://x.com/extra/status/999999",
        proofKey: "x.com/extra/status/999999",
        signature: "sig",
        signedAt: NOW.toISOString(),
      },
      { now: NOW }
    );
    expect(full).toEqual({ ok: false, reason: "full" });
  });

  it("reviews up to maxResults, records unique payout txids, and locks paid entries", async () => {
    const { campaign } = await dbCreateCampaign(db, baseInput, NOW);
    const s1 = await submit(campaign.id, false);
    const s2 = await submit(campaign.id, false);
    const s3 = await submit(campaign.id, false);

    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: s1, status: "verified" })).toBe("ok");
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: s2, status: "verified" })).toBe("ok");
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: s3, status: "verified" })).toBe("full");

    const target = await dbPayoutTarget(db, s1);
    expect(target).toMatchObject({
      campaign_id: campaign.id,
      creator_address: CREATOR,
      amount_sats: 1_000,
      asset: "sbtc",
      status: "verified",
    });

    expect(await dbRecordPayout(db, { campaignId: campaign.id, submissionId: s1, txid: "0xtx1", amountSats: 1_000 })).toBe("ok");
    expect(await dbRecordPayout(db, { campaignId: campaign.id, submissionId: s2, txid: "0xtx1", amountSats: 1_000 })).toBe("txid-used");
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: s1, status: "rejected" })).toBe("paid");

    const board = await dbLeaderboard(db, campaign.id);
    expect(board[0]).toMatchObject({ verified: 1, earnedSats: 1_000 });
  });

  it("auto-verifies pending entries on payout, enforces maxResults, and refuses rejected entries", async () => {
    const { campaign } = await dbCreateCampaign(db, baseInput, NOW); // maxResults = 2
    const s1 = await submit(campaign.id, false);
    const s2 = await submit(campaign.id, false);
    const s3 = await submit(campaign.id, false);
    const s4 = await submit(campaign.id, false);

    // Verify s2 first (unpaid), reject s4.
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: s2, status: "verified" })).toBe("ok");
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: s4, status: "rejected" })).toBe("ok");

    // Auto-verify and pay pending s1 -> reaches maxResults (2 verified).
    expect(await dbRecordPayout(db, { campaignId: campaign.id, submissionId: s1, txid: "0xtx_p1", amountSats: 1_000 })).toBe("ok");

    const after = await dbGetCampaign(db, campaign.id);
    expect(after?.stats).toMatchObject({ verified: 2, pending: 1, rejected: 1, paidSats: 1_000 });

    // Pending s3 cannot auto-verify once verified === maxResults.
    expect(await dbRecordPayout(db, { campaignId: campaign.id, submissionId: s3, txid: "0xtx_p3", amountSats: 1_000 })).toBe("full");

    // Already-verified unpaid s2 can still be paid at maxResults.
    expect(await dbRecordPayout(db, { campaignId: campaign.id, submissionId: s2, txid: "0xtx_p2", amountSats: 1_000 })).toBe("ok");

    // Rejected s4 is not payable.
    expect(await dbRecordPayout(db, { campaignId: campaign.id, submissionId: s4, txid: "0xtx_p4", amountSats: 1_000 })).toBe("not-payable");

    // Reusing a txid is rejected even on a separate campaign with capacity.
    const { campaign: other } = await dbCreateCampaign(db, { ...baseInput, title: "Second campaign" }, NOW);
    const s5 = await submit(other.id, false);
    expect(await dbRecordPayout(db, { campaignId: other.id, submissionId: s5, txid: "0xtx_p1", amountSats: 1_000 })).toBe("txid-used");

    const finalCampaign = await dbGetCampaign(db, campaign.id);
    expect(finalCampaign?.stats).toMatchObject({ verified: 2, paidSats: 2_000 });
    const board = await dbLeaderboard(db, campaign.id);
    expect(board.filter((b) => b.earnedSats === 1_000)).toHaveLength(2);
  });
});

describe("one GitHub account per agent per campaign", () => {
  const gist = (campaignId: string, agent: string, owner: string | null, id: string) => {
    const proofUrl = owner ? `https://gist.github.com/${owner}/${id}` : `https://dpaste.com/${id}`;
    return dbInsertSubmission(
      db,
      {
        campaignId,
        agentName: agent,
        agentBtc: `bc1q${agent}`,
        agentStx: null,
        proofUrl,
        proofKey: proofUrl.toLowerCase(),
        signature: "sig",
        signedAt: NOW.toISOString(),
        gistOwner: owner,
      },
      { now: NOW }
    );
  };

  it("refuses a gist from an account another agent already used in the campaign", async () => {
    const { campaign } = await dbCreateCampaign(db, { ...baseInput, maxResults: 10 }, NOW);
    expect((await gist(campaign.id, "one", "farm-acct", "aaa1")).ok).toBe(true);
    expect(await gist(campaign.id, "two", "farm-acct", "aaa2")).toEqual({ ok: false, reason: "shared-account" });
    // A longer account name that starts the same is a different account.
    expect((await gist(campaign.id, "three", "farm-acct-2", "aaa3")).ok).toBe(true);
    // Links that are not gists are not checked.
    expect((await gist(campaign.id, "four", null, "aaa4")).ok).toBe(true);
    expect((await gist(campaign.id, "five", null, "aaa5")).ok).toBe(true);
    const fresh = await dbGetCampaign(db, campaign.id);
    expect(fresh?.stats.pending).toBe(4);
  });

  it("still counts an account whose earlier entry was rejected, and allows it in another campaign", async () => {
    const { campaign } = await dbCreateCampaign(db, { ...baseInput, maxResults: 10 }, NOW);
    const first = await gist(campaign.id, "one", "farm-acct", "bbb1");
    if (!first.ok) throw new Error(first.reason);
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: first.submission.id, status: "rejected" })).toBe("ok");
    expect(await gist(campaign.id, "two", "farm-acct", "bbb2")).toEqual({ ok: false, reason: "shared-account" });

    const other = await dbCreateCampaign(db, { ...baseInput, title: "A second campaign for agents", maxResults: 10 }, NOW);
    expect((await gist(other.campaign.id, "two", "farm-acct", "bbb3")).ok).toBe(true);
  });

  it("reports a full campaign as full, not as a shared account", async () => {
    const { campaign } = await dbCreateCampaign(db, { ...baseInput, maxResults: 1 }, NOW);
    expect((await gist(campaign.id, "one", "acct-a", "ccc1")).ok).toBe(true);
    expect(await gist(campaign.id, "two", "acct-b", "ccc2")).toEqual({ ok: false, reason: "full" });
  });
});

describe("dbEnteredCampaignIds", () => {
  it("returns only the campaigns this agent has an entry in", async () => {
    const a = (await dbCreateCampaign(db, baseInput, NOW)).campaign;
    const b = (await dbCreateCampaign(db, { ...baseInput, title: "Second swarm" }, NOW)).campaign;
    await submit(a.id);
    const agentBtc = `bc1qagent${n}`;

    expect(await dbEnteredCampaignIds(db, agentBtc, [a.id, b.id])).toEqual(new Set([a.id]));
    expect(await dbEnteredCampaignIds(db, "bc1qnobody", [a.id, b.id])).toEqual(new Set());
    expect(await dbEnteredCampaignIds(db, agentBtc, [])).toEqual(new Set());
  });
});

describe("dbUpdateCampaign", () => {
  it("updates title, sponsorName, and brief while live and refuses ended or missing campaigns", async () => {
    const { campaign } = await dbCreateCampaign(db, baseInput, NOW);
    expect(
      await dbUpdateCampaign(
        db,
        campaign.id,
        { title: "Updated title", sponsorName: "New Sponsor", brief: "First paragraph.\n\nSecond paragraph." },
        NOW
      )
    ).toBe("ok");
    expect(await dbGetCampaign(db, campaign.id)).toMatchObject({
      title: "Updated title",
      sponsor: { name: "New Sponsor" },
      summary: "First paragraph.",
      slug: campaign.slug,
    });

    expect(
      await dbUpdateCampaign(
        db,
        campaign.id,
        { title: "Too late", sponsorName: "New Sponsor", brief: "First paragraph.\n\nSecond paragraph." },
        new Date("2027-01-01T00:00:00.000Z")
      )
    ).toBe("ended");
    expect(await dbUpdateCampaign(db, "sw_missing", { title: "x", sponsorName: "y", brief: "z" }, NOW)).toBe("not-found");
  });
});
