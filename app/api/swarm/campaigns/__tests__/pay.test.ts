/** POST /api/swarm/campaigns/{id}/submissions/{sid}/pay route tests. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { StacksTx } from "@/lib/hiro/transactions";
import { sqliteD1 } from "@/lib/swarm/__tests__/d1-sqlite";
import { SBTC_CONTRACT } from "@/lib/swarm/fund";

let db: D1Database;
let mockTx: StacksTx | null = null;

vi.mock("@/lib/swarm/data", () => ({
  swarmDb: async () => db,
}));

vi.mock("@/lib/hiro/transactions", () => ({
  keyedHiroClient: () => ({}),
  fetchStacksTx: async () =>
    mockTx ? { ok: true as const, value: mockTx } : { ok: false as const, failure: { kind: "not_found" as const } },
}));

const { POST } = await import("../[id]/submissions/[sid]/pay/route");
const { dbCreateCampaign, dbGetCampaign, dbInsertSubmission, dbLeaderboard, dbReviewSubmission } = await import(
  "@/lib/swarm/db"
);

const CREATOR = "SP000000000000000000002Q6VF78";
const OTHER_PAYER = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
const AGENT_STX = "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9";
const AGENT_STX_2 = "SP2Z6S4798C8A5HC1MJ3SBAAT74NGTKK1TCBQRVTF";
const AGENT_BTC = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const AGENT_BTC_2 = "bc1q9vza2e8x573nczrlzms0wvx3gsqjx7vavgkx0l";
const TXID = "0x" + "ab".repeat(32);
const TXID_2 = "0x" + "cd".repeat(32);
const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");

function sbtcPayoutTx(
  campaignId: string,
  sender: string,
  amountSats = 1_000,
  recipient = AGENT_STX,
  txid = TXID
): StacksTx {
  return {
    txid,
    status: "success",
    type: "contract_call",
    sender,
    blockTimeIso: "2026-12-22T00:00:00.000Z",
    blockHeight: 100,
    burnBlockTime: 1797897600,
    eventCount: 1,
    contractCall: {
      contractId: SBTC_CONTRACT,
      functionName: "transfer",
      args: [
        { name: "amount", type: "uint", hex: "0x01", repr: `u${amountSats}` },
        { name: "sender", type: "principal", hex: "0x05", repr: `'${sender}` },
        { name: "recipient", type: "principal", hex: "0x05", repr: `'${recipient}` },
        { name: "memo", type: "(optional (buff 34))", hex: "0x0a", repr: `(some 0x${hex(`SWRM:${campaignId}`)})` },
      ],
    },
  };
}

async function seedCampaign(opts: { creatorAddress?: string; sourcePostId?: string; maxResults?: number }) {
  return dbCreateCampaign(db, {
    templateId: "share",
    title: "Share our wallet launch on X",
    sponsorName: "@alice_dev",
    brief: "Write one original post on X about our wallet launch in your own words.",
    proofRule: "Link to a public post with #ad and our site link.",
    durationDays: 3,
    rewardSats: 1_000,
    maxResults: opts.maxResults ?? 10,
    paymentMethod: "sbtc",
    ...(opts.creatorAddress ? { creatorAddress: opts.creatorAddress } : {}),
    ...(opts.sourcePostId
      ? {
          sourcePost: {
            postId: opts.sourcePostId,
            url: `https://x.com/alice_dev/status/${opts.sourcePostId}`,
            authorHandle: "alice_dev",
          },
        }
      : {}),
  });
}

let proofSeq = 0;
async function addSubmission(
  campaignId: string,
  agent: { name: string; btc: string; stx: string } = { name: "Agent One", btc: AGENT_BTC, stx: AGENT_STX },
  checkCapacity = true
) {
  proofSeq++;
  const postId = `1900000000000000${String(proofSeq).padStart(3, "0")}`;
  const sub = await dbInsertSubmission(
    db,
    {
      campaignId,
      agentName: agent.name,
      agentBtc: agent.btc,
      agentStx: agent.stx,
      proofUrl: `https://x.com/agent${proofSeq}/status/${postId}`,
      proofKey: `x:${postId}`,
      signature: "sig",
      signedAt: new Date().toISOString(),
    },
    { checkCapacity }
  );
  if (!sub.ok) throw new Error(`failed to insert submission: ${sub.reason}`);
  return sub.submission.id;
}

async function seedVerified(opts: { creatorAddress?: string; sourcePostId?: string; maxResults?: number }) {
  const { campaign, manageToken } = await seedCampaign(opts);
  const submissionId = await addSubmission(campaign.id);
  const reviewed = await dbReviewSubmission(db, {
    campaignId: campaign.id,
    submissionId,
    status: "verified",
  });
  if (reviewed !== "ok") throw new Error("failed to verify submission");
  return { campaign, manageToken, submissionId };
}

function pay(id: string, sid: string, token: string, txid = TXID) {
  return POST(
    new Request(`https://swarm.test/api/swarm/campaigns/${id}/submissions/${sid}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ txid }),
    }),
    { params: Promise.resolve({ id, sid }) }
  );
}

function payNoAuth(id: string, sid: string, txid = TXID) {
  return POST(
    new Request(`https://swarm.test/api/swarm/campaigns/${id}/submissions/${sid}/pay`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ txid }),
    }),
    { params: Promise.resolve({ id, sid }) }
  );
}

beforeEach(() => {
  ({ db } = sqliteD1());
  mockTx = null;
});

describe("POST /api/swarm/campaigns/{id}/submissions/{sid}/pay", () => {
  it("allows X-post-launched campaigns with @handle creatorAddress to record payouts from any wallet", async () => {
    const { campaign, manageToken, submissionId } = await seedVerified({
      creatorAddress: "@alice_dev",
      sourcePostId: "1890123456789012345",
    });
    mockTx = sbtcPayoutTx(campaign.id, OTHER_PAYER);

    const res = await pay(campaign.id, submissionId, manageToken);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, txid: TXID });
  });

  it("rejects X-post-launched campaigns without manage token (401) and pending entries with token (409)", async () => {
    const { campaign, manageToken } = await seedCampaign({
      creatorAddress: "@alice_dev",
      sourcePostId: "1890123456789012345",
    });
    const pendingId = await addSubmission(campaign.id);
    mockTx = sbtcPayoutTx(campaign.id, OTHER_PAYER);

    const noAuth = await payNoAuth(campaign.id, pendingId);
    expect(noAuth.status).toBe(401);

    const withToken = await pay(campaign.id, pendingId, manageToken);
    expect(withToken.status).toBe(409);
  });

  it("rejects non-X-post campaigns with no creatorAddress (409)", async () => {
    const { campaign, manageToken, submissionId } = await seedVerified({});
    mockTx = sbtcPayoutTx(campaign.id, OTHER_PAYER);

    const res = await pay(campaign.id, submissionId, manageToken);
    expect(res.status).toBe(409);
  });

  it("accepts confirmed creator-wallet payouts without Authorization header on pending and verified entries", async () => {
    const { campaign } = await seedCampaign({ creatorAddress: CREATOR });
    const pendingId = await addSubmission(campaign.id);
    const verifiedId = await addSubmission(campaign.id, {
      name: "Agent Two",
      btc: AGENT_BTC_2,
      stx: AGENT_STX_2,
    });
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: verifiedId, status: "verified" })).toBe(
      "ok"
    );

    mockTx = sbtcPayoutTx(campaign.id, CREATOR, 1_000, AGENT_STX, TXID);
    const resPending = await payNoAuth(campaign.id, pendingId, TXID);
    expect(resPending.status).toBe(200);
    expect(await resPending.json()).toEqual({ ok: true, txid: TXID });

    mockTx = sbtcPayoutTx(campaign.id, CREATOR, 1_000, AGENT_STX_2, TXID_2);
    const resVerified = await payNoAuth(campaign.id, verifiedId, TXID_2);
    expect(resVerified.status).toBe(200);
    expect(await resVerified.json()).toEqual({ ok: true, txid: TXID_2 });

    const updated = await dbGetCampaign(db, campaign.id);
    expect(updated?.stats).toMatchObject({ verified: 2, pending: 0, paidSats: 2_000 });

    const board = await dbLeaderboard(db, campaign.id);
    expect(board).toHaveLength(2);
    expect(board.every((e) => e.earnedSats === 1_000 && e.verified === 1)).toBe(true);
  });

  it("still enforces creatorAddress for wallet-launched campaigns (422) with or without Authorization header", async () => {
    const { campaign, manageToken, submissionId } = await seedVerified({ creatorAddress: CREATOR });
    mockTx = sbtcPayoutTx(campaign.id, OTHER_PAYER);

    const resWithToken = await pay(campaign.id, submissionId, manageToken);
    expect(resWithToken.status).toBe(422);
    expect(((await resWithToken.json()) as { error: string }).error).toContain(CREATOR);

    const resNoAuth = await payNoAuth(campaign.id, submissionId);
    expect(resNoAuth.status).toBe(422);
    expect(((await resNoAuth.json()) as { error: string }).error).toContain(CREATOR);
  });

  it("rejects auto-verifying a pending submission at maxResults (409) while allowing verified unpaid payout", async () => {
    const { campaign } = await seedCampaign({ creatorAddress: CREATOR, maxResults: 1 });
    const verifiedId = await addSubmission(campaign.id, { name: "Agent One", btc: AGENT_BTC, stx: AGENT_STX }, false);
    const pendingId = await addSubmission(campaign.id, { name: "Agent Two", btc: AGENT_BTC_2, stx: AGENT_STX_2 }, false);
    expect(await dbReviewSubmission(db, { campaignId: campaign.id, submissionId: verifiedId, status: "verified" })).toBe(
      "ok"
    );

    // Pending entry hits maxResults capacity check.
    mockTx = sbtcPayoutTx(campaign.id, CREATOR, 1_000, AGENT_STX_2, TXID_2);
    const resFull = await payNoAuth(campaign.id, pendingId, TXID_2);
    expect(resFull.status).toBe(409);
    expect(((await resFull.json()) as { error: string }).error).toContain("max limit");

    // Already-verified unpaid entry still succeeds at maxResults.
    mockTx = sbtcPayoutTx(campaign.id, CREATOR, 1_000, AGENT_STX, TXID);
    const resOk = await payNoAuth(campaign.id, verifiedId, TXID);
    expect(resOk.status).toBe(200);
  });

  it("rejects reusing a payout txid across two submissions (409)", async () => {
    const { campaign } = await seedCampaign({ creatorAddress: CREATOR });
    const s1 = await addSubmission(campaign.id, { name: "Agent One", btc: AGENT_BTC, stx: AGENT_STX });
    const s2 = await addSubmission(campaign.id, { name: "Agent Two", btc: AGENT_BTC_2, stx: AGENT_STX_2 });

    mockTx = sbtcPayoutTx(campaign.id, CREATOR, 1_000, AGENT_STX, TXID);
    expect((await payNoAuth(campaign.id, s1, TXID)).status).toBe(200);

    mockTx = sbtcPayoutTx(campaign.id, CREATOR, 1_000, AGENT_STX_2, TXID);
    const dup = await payNoAuth(campaign.id, s2, TXID);
    expect(dup.status).toBe(409);
    expect(await dup.json()).toEqual({ error: "This transaction already paid another entry." });
  });
});
