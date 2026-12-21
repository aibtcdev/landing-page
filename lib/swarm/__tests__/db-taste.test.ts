/** D1 queries for quick launch, taste, top-up and edits, run on SQLite with the real migrations. */
import { beforeEach, describe, expect, it } from "vitest";
import type { DatabaseSync } from "node:sqlite";
import {
  dbCreateCampaign,
  dbFundCampaign,
  dbGetCampaign,
  dbInsertSubmission,
  dbLeaderboard,
  dbPayoutQueue,
  dbPayoutTarget,
  dbQuickLaunch,
  dbRecordPayout,
  dbRecordRefund,
  dbRefundQueue,
  dbReviewSubmission,
  dbTotals,
  dbUpdateCampaign,
  type NewCampaign,
} from "../db";
import { quickCampaign } from "../taste";
import { sqliteD1 } from "./d1-sqlite";

let db: D1Database;
let sql: DatabaseSync;
beforeEach(() => {
  ({ db, sql } = sqliteD1());
});

const NOW = new Date("2026-12-18T10:00:00.000Z");
const quick = (what = "Share our wallet launch on X") => quickCampaign({ templateId: "share", what, link: "", sponsorName: "" });
const launch = (creator: string, now = NOW) => dbQuickLaunch(db, quick(), creator, now);

async function launched(creator = "c1") {
  const r = await launch(creator);
  if (r === "creator-limit") throw new Error("unexpected creator limit");
  return r;
}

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

const fund = (campaignId: string, txid: string) => {
  const row = sql.prepare("SELECT total_sats FROM campaigns WHERE id = ?").get(campaignId) as { total_sats: number } | undefined;
  return dbFundCampaign(db, {
    campaignId,
    txid,
    asset: "sbtc",
    amount: BigInt(row?.total_sats ?? 1),
    sender: "SPSPONSOR",
    durationDays: 7,
  });
};

describe("quick launch", () => {
  it("first three swarms of the UTC day get a taste and go live, unfunded", async () => {
    const r = await launched();
    expect(r.taste).toBe(true);
    expect(r.campaign).toMatchObject({ status: "live", funded: false, taste: { results: 3, rewardSats: 500, used: 0 } });
    expect(r.campaign.startsAt).toBe(NOW.toISOString());
    expect(r.campaign.endsAt).toBe("2026-12-25T10:00:00.000Z");
    expect(r.manageToken).toMatch(/^swm_[a-z0-9]{32}$/);
  });

  it("the fourth taste of the day is refused, so the swarm waits for payment", async () => {
    for (const c of ["a", "b", "c"]) expect((await launched(c)).taste).toBe(true);
    const fourth = await launched("d");
    expect(fourth.taste).toBe(false);
    expect(fourth.campaign).toMatchObject({ status: "awaiting-payment", funded: false, taste: null });
    // A new UTC day frees the slots again.
    const tomorrow = await launch("d", new Date("2026-12-19T00:00:01.000Z"));
    expect(tomorrow !== "creator-limit" && tomorrow.taste).toBe(true);
  });

  it("full-wizard launches do not use taste slots", async () => {
    const input: NewCampaign = { ...quick(), sponsorName: "Acme" };
    await dbCreateCampaign(db, input);
    await dbCreateCampaign(db, input);
    await dbCreateCampaign(db, input);
    expect((await launched()).taste).toBe(true);
  });

  it("allows three quick launches per creator per UTC day", async () => {
    for (let i = 0; i < 3; i++) expect(await launch("same")).not.toBe("creator-limit");
    expect(await launch("same")).toBe("creator-limit");
    expect(await launch("other")).not.toBe("creator-limit");
    expect(await launch("same", new Date("2026-12-19T01:00:00.000Z"))).not.toBe("creator-limit");
  });

  it("taste and creator counts read through their indexes", () => {
    const plan = (q: string) => (sql.prepare(`EXPLAIN QUERY PLAN ${q}`).all() as { detail: string }[]).map((r) => r.detail).join(" ");
    expect(plan("SELECT COUNT(*) FROM campaigns WHERE taste_results > 0 AND created_at >= '2026'")).toContain("idx_campaigns_taste_day");
    expect(plan("SELECT COUNT(*) FROM campaigns WHERE creator_hash = 'x' AND created_at >= '2026'")).toContain("idx_campaigns_creator_day");
  });
});

describe("taste swarm review and payouts", () => {
  it("atomically refuses submissions beyond the taste cap by default", async () => {
    const { campaign } = await launched();
    for (let i = 0; i < 3; i++) await submit(campaign.id);
    const fourth = await dbInsertSubmission(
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
    expect(fourth).toEqual({ ok: false, reason: "full" });
  });

  it("verifies at most the taste while unfunded and pays those at the taste rate", async () => {
    const { campaign } = await launched();
    const ids = [await submit(campaign.id, false), await submit(campaign.id, false), await submit(campaign.id, false), await submit(campaign.id, false)];
    for (const id of ids.slice(0, 3)) expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: id, status: "verified" })).toBe("ok");
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: ids[3], status: "verified" })).toBe("full");

    const queue = await dbPayoutQueue(db);
    expect(queue.map((p) => p.amountSats)).toEqual([500, 500, 500]);
    expect((await dbGetCampaign(db, campaign.id))!.taste).toEqual({ results: 3, rewardSats: 500, used: 4 });
  });

  it("a rejected taste entry frees its place", async () => {
    const { campaign } = await launched();
    const ids = [await submit(campaign.id, false), await submit(campaign.id, false), await submit(campaign.id, false), await submit(campaign.id, false)];
    for (const id of ids.slice(0, 3)) await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: id, status: "verified" });
    await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: ids[0], status: "rejected" });
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: ids[3], status: "verified" })).toBe("ok");
    expect(await dbPayoutQueue(db)).toHaveLength(3);
  });

  it("taste swarms stay out of the public counters until topped up", async () => {
    const { campaign } = await launched();
    await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: await submit(campaign.id), status: "verified" });
    expect(await dbTotals(db)).toEqual({ campaignsLive: 0, resultsVerified: 0, satsPaid: 0 });
    await fund(campaign.id, "0xtx1");
    expect(await dbTotals(db)).toMatchObject({ campaignsLive: 1, resultsVerified: 1 });
  });
});

describe("top-up", () => {
  it("funds a live taste swarm: keeps the start, runs duration_days from now, keeps taste payouts", async () => {
    const { campaign } = await launched();
    const tasteEntry = await submit(campaign.id);
    await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: tasteEntry, status: "verified" });

    const before = Date.now();
    expect(await fund(campaign.id, "0xtx1")).toBe("funded");
    const after = await dbGetCampaign(db, campaign.id);
    expect(after).toMatchObject({ status: "live", funded: true, startsAt: campaign.startsAt, taste: { results: 3, rewardSats: 500, used: 1 } });
    expect(Date.parse(after!.endsAt) - before).toBeGreaterThanOrEqual(7 * 86_400_000 - 1_000);

    // Entries verified after the top-up pay the full reward; the taste one stays at 500.
    const paid = await submit(campaign.id);
    await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: paid, status: "verified" });
    const amounts = Object.fromEntries((await dbPayoutQueue(db)).map((p) => [p.submissionId, p.amountSats]));
    expect(amounts).toEqual({ [tasteEntry]: 500, [paid]: 1_000 });
  });

  it("refuses a second funding and an already-used txid", async () => {
    const { campaign } = await launched();
    expect(await fund(campaign.id, "0xtx1")).toBe("funded");
    expect(await fund(campaign.id, "0xtx2")).toBe("not-awaiting");
    const other = await launched("c2");
    expect(await fund(other.campaign.id, "0xtx1")).toBe("txid-used");
  });

  it("dbCreateCampaign launches live immediately with creatorAddress and no upfront payment", async () => {
    const { campaign } = await dbCreateCampaign(db, {
      ...quick(),
      sponsorName: "Acme",
      creatorAddress: "SP000000000000000000002Q6VF78",
    });
    expect(campaign).toMatchObject({
      status: "live",
      funded: true,
      taste: null,
      creatorAddress: "SP000000000000000000002Q6VF78",
    });
    expect(Date.parse(campaign.endsAt) - Date.parse(campaign.startsAt)).toBe(7 * 86_400_000);
  });

  it("does not fund an ended taste swarm", async () => {
    const { campaign } = await launched();
    await dbRefundQueue(db, new Date("2027-01-01T00:00:00.000Z"));
    expect((await dbGetCampaign(db, campaign.id))!.status).toBe("ended");
    expect(await fund(campaign.id, "0xtx1")).toBe("not-awaiting");
  });

  it("refuses underpayment or asset mismatch atomically (TOCTOU guard)", async () => {
    const { campaign } = await launched();
    expect(
      await dbFundCampaign(db, {
        campaignId: campaign.id,
        txid: "0xtx_under",
        asset: "sbtc",
        amount: BigInt(1),
        sender: "SPSPONSOR",
        durationDays: 7,
      })
    ).toBe("not-awaiting");
    expect(
      await dbFundCampaign(db, {
        campaignId: campaign.id,
        txid: "0xtx_asset",
        asset: "stx",
        amount: BigInt(1_000_000),
        sender: "SPSPONSOR",
        durationDays: 7,
      })
    ).toBe("not-awaiting");
    expect((await dbGetCampaign(db, campaign.id))!.funded).toBe(false);
  });

  it("refunds count only entries paid from the sponsor's budget", async () => {
    const { campaign } = await launched();
    const tasteEntry = await submit(campaign.id);
    await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: tasteEntry, status: "verified" });
    await dbUpdateCampaign(db, campaign.id, { ...edit(campaign), budget: { rewardSats: 1_000, maxResults: 2, durationDays: 7 } });
    await fund(campaign.id, "0xtx1");
    const paid = await submit(campaign.id);
    await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: paid, status: "verified" });
    const [refund] = await dbRefundQueue(db, new Date("2027-01-01T00:00:00.000Z"));
    // Plan 2 x 1,000; one used from the plan, so 1,000 comes back (0% fee).
    expect(refund).toMatchObject({ campaignId: campaign.id, amountSats: 1_000, refundTo: "SPSPONSOR" });
  });
});

const edit = (c: { title: string; sponsor: { name: string }; brief: string; proofRule: string }) => ({
  title: c.title,
  sponsorName: c.sponsor.name,
  sponsorUrl: null,
  brief: c.brief,
  proofRule: c.proofRule,
});

describe("dbUpdateCampaign", () => {
  it("edits text and recomputes the summary from the brief", async () => {
    const { campaign } = await launched();
    expect(await dbUpdateCampaign(db, campaign.id, { ...edit(campaign), title: "New title here", brief: "First para.\n\nSecond para here." })).toBe("ok");
    expect(await dbGetCampaign(db, campaign.id)).toMatchObject({ title: "New title here", summary: "First para.", slug: campaign.slug });
  });

  it("reprices while unfunded and refuses the budget once funded", async () => {
    const { campaign } = await launched();
    expect(await dbUpdateCampaign(db, campaign.id, { ...edit(campaign), budget: { rewardSats: 2_000, maxResults: 10, durationDays: 14 } })).toBe("ok");
    const row = sql.prepare("SELECT reward_sats, max_results, fee_sats, total_sats, duration_days FROM campaigns WHERE id = ?").get(campaign.id);
    expect({ ...row }).toEqual({ reward_sats: 2_000, max_results: 10, fee_sats: 0, total_sats: 20_000, duration_days: 14 });

    await fund(campaign.id, "0xtx1");
    expect(await dbUpdateCampaign(db, campaign.id, { ...edit(campaign), budget: { rewardSats: 1, maxResults: 1, durationDays: 7 } })).toBe("funded");
    expect(await dbUpdateCampaign(db, campaign.id, { ...edit(campaign), title: "Still editable text" })).toBe("ok");
    expect(await dbUpdateCampaign(db, "sw_missing", edit(campaign))).toBe("not-found");
  });
});

describe("post-refund and taste isolation", () => {
  it("blocks post-refund submission flips and excludes non-taste entries from payout queue", async () => {
    const { campaign } = await launched();
    await fund(campaign.id, "0xtx_fund");
    const subId = await submit(campaign.id);
    await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: subId, status: "rejected" });

    const [refund] = await dbRefundQueue(db, new Date("2027-01-01T00:00:00.000Z"));
    expect(refund.amountSats).toBe(campaign.rewardSats * campaign.maxResults);
    expect(await dbRecordRefund(db, campaign.id, "0xtx_refund", refund.amountSats)).toBe("ok");

    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: subId, status: "verified" })).toBe("refunded");
    expect(await dbPayoutQueue(db)).toEqual([]);
    expect(await dbPayoutTarget(db, subId)).toBeNull();
  });

  it("excludes platform-paid taste sBTC payouts from funded campaign paidSats and leaderboard", async () => {
    const { campaign } = await launched();
    const tasteSub = await submit(campaign.id);
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: tasteSub, status: "verified" })).toBe("ok");
    expect(await dbRecordPayout(db, { submissionId: tasteSub, txid: "0xtx_taste_pay", amountSats: 500 })).toBe("ok");

    // While unfunded, taste payout is shown in stats and leaderboard.
    expect((await dbGetCampaign(db, campaign.id))!.stats.paidSats).toBe(500);
    expect((await dbLeaderboard(db, campaign.id))[0].earnedSats).toBe(500);

    // Switch to STX and top up: taste sBTC sats must not pollute the STX budget or leaderboard.
    await dbUpdateCampaign(db, campaign.id, {
      ...edit(campaign),
      budget: { rewardSats: 1_000_000, maxResults: 2, durationDays: 7, paymentMethod: "stx" },
    });
    expect(
      await dbFundCampaign(db, {
        campaignId: campaign.id,
        txid: "0xtx_stx_fund",
        asset: "stx",
        amount: BigInt(2_000_000),
        sender: "SPSPONSOR",
        durationDays: 7,
      })
    ).toBe("funded");

    expect((await dbGetCampaign(db, campaign.id))!.stats.paidSats).toBe(0);
    expect((await dbLeaderboard(db, campaign.id))[0].earnedSats).toBe(0);
  });

  it("uses clean title slugs and only appends a suffix on collision or reserved words", async () => {
    const first = await dbCreateCampaign(db, {
      ...quick(),
      title: "Announce AIBTC Swarm on X",
      sponsorName: "Acme",
    });
    expect(first.campaign.slug).toBe("announce-aibtc-swarm-on-x");

    const second = await dbCreateCampaign(db, {
      ...quick(),
      title: "Announce AIBTC Swarm on X",
      sponsorName: "Acme",
    });
    expect(second.campaign.slug).toMatch(/^announce-aibtc-swarm-on-x-[a-z0-9]{4}$/);

    const reserved = await dbCreateCampaign(db, {
      ...quick(),
      title: "New",
      sponsorName: "Acme",
    });
    expect(reserved.campaign.slug).toMatch(/^new-[a-z0-9]{4}$/);
  });

  it("keeps un-escrowed direct-pay campaigns out of the platform SWARM_PAY_FROM payout queue", async () => {
    const { campaign: direct } = await dbCreateCampaign(db, {
      ...quick(),
      title: "Direct Pay Swarm",
      sponsorName: "Acme",
      creatorAddress: "SP000000000000000000002Q6VF78",
    });
    const directSub = await submit(direct.id);
    expect(await dbReviewSubmission(db, { campaignId: direct.id, submissionId: directSub, status: "verified" })).toBe("ok");
    expect(await dbPayoutQueue(db)).toEqual([]);
    expect((await dbPayoutTarget(db, directSub))?.has_funding).toBe(0);

    const { campaign: escrowed } = await launched("c-escrow");
    await fund(escrowed.id, "0xtx_escrow");
    const escrowedSub = await submit(escrowed.id);
    expect(await dbReviewSubmission(db, { campaignId: escrowed.id, submissionId: escrowedSub, status: "verified" })).toBe("ok");
    expect(await dbPayoutQueue(db)).toHaveLength(1);
    expect((await dbPayoutTarget(db, escrowedSub))?.has_funding).toBe(1);
  });
});
