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
const { dbCreateCampaign, dbInsertSubmission, dbReviewSubmission } = await import("@/lib/swarm/db");

const CREATOR = "SP000000000000000000002Q6VF78";
const OTHER_PAYER = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";
const AGENT_STX = "SP5Y3W3F78NKFH4HYFNDQMJC484VZWKDH35ZR2M9";
const AGENT_BTC = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const TXID = "0x" + "ab".repeat(32);
const hex = (s: string) => Buffer.from(s, "utf8").toString("hex");

function sbtcPayoutTx(campaignId: string, sender: string, amountSats = 1_000, recipient = AGENT_STX): StacksTx {
  return {
    txid: TXID,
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

async function seedVerified(opts: { creatorAddress?: string; sourcePostId?: string }) {
  const { campaign, manageToken } = await dbCreateCampaign(db, {
    templateId: "share",
    title: "Share our wallet launch on X",
    sponsorName: "@alice_dev",
    brief: "Write one original post on X about our wallet launch in your own words.",
    proofRule: "Link to a public post with #ad and our site link.",
    durationDays: 3,
    rewardSats: 1_000,
    maxResults: 10,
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

  const sub = await dbInsertSubmission(db, {
    campaignId: campaign.id,
    agentName: "Agent One",
    agentBtc: AGENT_BTC,
    agentStx: AGENT_STX,
    proofUrl: "https://x.com/agentone/status/1900000000000000001",
    proofKey: "x:1900000000000000001",
    signature: "sig",
    signedAt: new Date().toISOString(),
  });
  if (!sub.ok) throw new Error("failed to insert submission");

  const reviewed = await dbReviewSubmission(db, {
    campaignId: campaign.id,
    submissionId: sub.submission.id,
    status: "verified",
  });
  if (reviewed !== "ok") throw new Error("failed to verify submission");

  return { campaign, manageToken, submissionId: sub.submission.id };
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

  it("rejects non-X-post campaigns with no creatorAddress (409)", async () => {
    const { campaign, manageToken, submissionId } = await seedVerified({});
    mockTx = sbtcPayoutTx(campaign.id, OTHER_PAYER);

    const res = await pay(campaign.id, submissionId, manageToken);
    expect(res.status).toBe(409);
  });

  it("still enforces creatorAddress for wallet-launched campaigns (422)", async () => {
    const { campaign, manageToken, submissionId } = await seedVerified({ creatorAddress: CREATOR });
    mockTx = sbtcPayoutTx(campaign.id, OTHER_PAYER);

    const res = await pay(campaign.id, submissionId, manageToken);
    expect(res.status).toBe(422);
    const data = (await res.json()) as { error: string };
    expect(data.error).toContain(CREATOR);
  });
});
