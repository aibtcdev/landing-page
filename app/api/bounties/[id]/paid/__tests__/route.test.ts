import { describe, it, expect, beforeEach, vi } from "vitest";

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: async () => ({
    env: { VERIFIED_AGENTS: {}, DB: {}, LOGS: undefined },
    ctx: undefined,
  }),
}));

const verifySignatureMock = vi.fn();
vi.mock("@/lib/bitcoin-verify", () => ({
  verifyBitcoinSignature: (...args: unknown[]) => verifySignatureMock(...args),
}));

const getBountyMock = vi.fn();
const getSubmissionMock = vi.fn();
const isTxidRedeemedMock = vi.fn();
const verifyPayoutTxidMock = vi.fn();
const recordMemberPaymentsMock = vi.fn();
const listMembersMock = vi.fn();
const reserveTxidMock = vi.fn();
const markPayoutUnreadMock = vi.fn();
const clearPayoutUnreadMock = vi.fn();
const listUnreadPayoutsMock = vi.fn();

vi.mock("@/lib/bounty", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/bounty")>();
  return {
    ...actual,
    getBounty: (...args: unknown[]) => getBountyMock(...args),
    getSubmission: (...args: unknown[]) => getSubmissionMock(...args),
    isTxidRedeemed: (...args: unknown[]) => isTxidRedeemedMock(...args),
    verifyPayoutTxid: (...args: unknown[]) => verifyPayoutTxidMock(...args),
    recordMemberPayments: (...args: unknown[]) => recordMemberPaymentsMock(...args),
    listMembers: (...args: unknown[]) => listMembersMock(...args),
    reserveTxid: (...args: unknown[]) => reserveTxidMock(...args),
    markPayoutUnread: (...args: unknown[]) => markPayoutUnreadMock(...args),
    clearPayoutUnread: (...args: unknown[]) => clearPayoutUnreadMock(...args),
    listUnreadPayouts: (...args: unknown[]) => listUnreadPayoutsMock(...args),
  };
});

import { POST } from "../route";
import { NextRequest } from "next/server";
import {
  ACCEPT_GRACE_MS,
  PAY_GRACE_MS,
  type BountyRecord,
  type BountyTeamMember,
} from "@/lib/bounty";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const POSTER_BTC = "bc1qposter0000000000000000000000000000000000";
const POSTER_STX = "SP2C2YFP12AJZB4MABJBAJ55XECVS7E4PMMZ89YZR";
const WINNER_BTC = "bc1qwinner0000000000000000000000000000000000";
const WINNER_STX = "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE";
const BOUNTY_ID = "mukrrrze1aaffcc1ff00";
const SUBMISSION_ID = "sub00000000000000001";
const TXID = "0x5b601f08468d72bc9091f5681414a098deb68b7613f30ef808d7a87cd6e33320";
const PARTNER_BTC = "bc1qpartner000000000000000000000000000000000";
const PARTNER_STX = "SP229F3KDGJJ79DMAPHKYQD6KF6DXM2NPAKHZ51HR";

function member(btcAddress: string, stxAddress: string, shareSats: number, paidTxid?: string): BountyTeamMember {
  return {
    btcAddress,
    stxAddress,
    role: btcAddress === WINNER_BTC ? "lead" : "member",
    shareSats,
    confirmed: true,
    ...(paidTxid && { paidTxid, paidAt: new Date().toISOString() }),
  };
}

const SOLO_TEAM = [member(WINNER_BTC, WINNER_STX, 5000)];

function verifiedSolo(blockTimeIso: string) {
  return {
    ok: true,
    canonicalTxid: TXID,
    blockTimeIso,
    matched: [{ btcAddress: WINNER_BTC, stxAddress: WINNER_STX, eventIndex: 0, amount: 5000 }],
    underpaid: [],
  };
}

function makeBounty(overrides: Partial<BountyRecord> = {}): BountyRecord {
  const now = Date.now();
  const createdAt = new Date(now - 20 * 86_400_000).toISOString();
  const expiresAt = new Date(now - 15 * 86_400_000).toISOString();
  const acceptedAt = new Date(now - 2 * 86_400_000).toISOString();
  return {
    id: BOUNTY_ID,
    posterBtcAddress: POSTER_BTC,
    posterStxAddress: POSTER_STX,
    title: "Test bounty",
    description: "Do the thing",
    rewardSats: 5000,
    submissionCount: 1,
    createdAt,
    expiresAt,
    acceptedSubmissionId: SUBMISSION_ID,
    acceptedAt,
    updatedAt: acceptedAt,
    ...overrides,
  };
}

function paidRequest(txid: string = TXID) {
  const body = {
    txid,
    signedAt: new Date().toISOString(),
    signature: "G".repeat(88),
  };
  return new NextRequest(`https://aibtc.com/api/bounties/${BOUNTY_ID}/paid`, {
    method: "POST",
    body: JSON.stringify(body),
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  verifySignatureMock.mockReturnValue({ valid: true, address: POSTER_BTC });
  getSubmissionMock.mockResolvedValue({
    id: SUBMISSION_ID,
    bountyId: BOUNTY_ID,
    submitterBtcAddress: WINNER_BTC,
    submitterStxAddress: WINNER_STX,
    message: "Submission",
    createdAt: new Date(Date.now() - 16 * 86_400_000).toISOString(),
  });
  isTxidRedeemedMock.mockResolvedValue(null);
  listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, SOLO_TEAM]]));
  recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [WINNER_BTC], bountyPaid: true });
  reserveTxidMock.mockResolvedValue(undefined);
  markPayoutUnreadMock.mockResolvedValue(undefined);
  clearPayoutUnreadMock.mockResolvedValue(undefined);
  listUnreadPayoutsMock.mockResolvedValue([]);
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("POST /api/bounties/[id]/paid — pay-grace window vs proof arrival (#1110)", () => {
  it("marks paid when status is winner-announced and payment landed inside PAY_GRACE_MS", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock
      .mockResolvedValueOnce(bounty)
      .mockResolvedValueOnce({ ...bounty, paidTxid: TXID, paidAt: blockTimeIso });
    verifyPayoutTxidMock.mockResolvedValue(verifiedSolo(blockTimeIso));

    const res = await POST(paidRequest(), {
      params: Promise.resolve({ id: BOUNTY_ID }),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { bounty: { status: string; paidTxid: string } };
    expect(json.bounty.status).toBe("paid");
    expect(recordMemberPaymentsMock).toHaveBeenCalledWith(
      {},
      {
        bountyId: BOUNTY_ID,
        submissionId: SUBMISSION_ID,
        txid: TXID,
        paidAt: blockTimeIso,
        payments: [{ btcAddress: WINNER_BTC, eventIndex: 0, amountSats: 5000 }],
      }
    );
  });

  it("marks paid when proof arrives after PAY_GRACE_MS (status abandoned) if on-chain payment landed inside PAY_GRACE_MS", async () => {
    // Accepted 8 days ago -> derived status is "abandoned", but on-chain tx
    // landed 2 days after acceptance (well inside the 7-day PAY_GRACE_MS window).
    const acceptedAt = new Date(Date.now() - PAY_GRACE_MS - 86_400_000).toISOString();
    const blockTimeIso = new Date(Date.parse(acceptedAt) + 2 * 86_400_000).toISOString();
    const bounty = makeBounty({ acceptedAt, updatedAt: acceptedAt });

    getBountyMock
      .mockResolvedValueOnce(bounty)
      .mockResolvedValueOnce({ ...bounty, paidTxid: TXID, paidAt: blockTimeIso });
    verifyPayoutTxidMock.mockResolvedValue(verifiedSolo(blockTimeIso));

    const res = await POST(paidRequest(), {
      params: Promise.resolve({ id: BOUNTY_ID }),
    });

    expect(res.status).toBe(200);
    const json = (await res.json()) as { bounty: { status: string; paidAt: string } };
    expect(json.bounty.status).toBe("paid");
    expect(json.bounty.paidAt).toBe(blockTimeIso);
    expect(recordMemberPaymentsMock).toHaveBeenCalledWith(
      {},
      {
        bountyId: BOUNTY_ID,
        submissionId: SUBMISSION_ID,
        txid: TXID,
        paidAt: blockTimeIso,
        payments: [{ btcAddress: WINNER_BTC, eventIndex: 0, amountSats: 5000 }],
      }
    );
  });

  it("rejects with 422 invalid_state when on-chain payment landed at or after acceptedAt + PAY_GRACE_MS", async () => {
    const acceptedAt = new Date(Date.now() - PAY_GRACE_MS - 86_400_000).toISOString();
    // Paid exactly at the upper boundary (half-open: >= acceptedAt + PAY_GRACE_MS is late).
    const lateBlockTimeIso = new Date(Date.parse(acceptedAt) + PAY_GRACE_MS).toISOString();
    const bounty = makeBounty({ acceptedAt, updatedAt: acceptedAt });

    getBountyMock.mockResolvedValue(bounty);
    verifyPayoutTxidMock.mockResolvedValue(verifiedSolo(lateBlockTimeIso));

    const res = await POST(paidRequest(), {
      params: Promise.resolve({ id: BOUNTY_ID }),
    });

    expect(res.status).toBe(422);
    const json = (await res.json()) as { error: string; message: string; status: string };
    expect(json.error).toBe("invalid_state");
    expect(json.status).toBe("abandoned");
    expect(json.message).toContain("pay-grace window closed");
    expect(recordMemberPaymentsMock).not.toHaveBeenCalled();
  });

  it("answers 429 with Retry-After when Hiro is rate-limited, not a terminal 400", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    verifyPayoutTxidMock.mockResolvedValue({
      ok: false,
      code: "RATE_LIMITED",
      message: "Hiro rate limit reached. Retry after a short delay.",
      retryAfterSeconds: 7,
    });

    const res = await POST(paidRequest(), {
      params: Promise.resolve({ id: BOUNTY_ID }),
    });

    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("7");
    const json = (await res.json()) as { code: string; retryAfterSeconds: number };
    expect(json).toMatchObject({ code: "RATE_LIMITED", retryAfterSeconds: 7 });
    expect(recordMemberPaymentsMock).not.toHaveBeenCalled();
  });

  it("answers 503 with Retry-After when Hiro cannot be read, not a terminal 400", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    verifyPayoutTxidMock.mockResolvedValue({
      ok: false,
      code: "HIRO_UNREACHABLE",
      message: "Could not read the transaction events.",
    });

    const res = await POST(paidRequest(), {
      params: Promise.resolve({ id: BOUNTY_ID }),
    });

    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("30");
    const json = (await res.json()) as { code: string; retryAfterSeconds: number };
    expect(json).toMatchObject({ code: "HIRO_UNREACHABLE", retryAfterSeconds: 30 });
    expect(recordMemberPaymentsMock).not.toHaveBeenCalled();
  });

  it("rejects with 422 before hitting Hiro when bounty was abandoned without ever accepting a submission", async () => {
    const expiresAt = new Date(Date.now() - ACCEPT_GRACE_MS - 86_400_000).toISOString();
    const unacceptedAbandoned = makeBounty({
      expiresAt,
      acceptedAt: undefined,
      acceptedSubmissionId: undefined,
    });
    getBountyMock.mockResolvedValue(unacceptedAbandoned);

    const res = await POST(paidRequest(), {
      params: Promise.resolve({ id: BOUNTY_ID }),
    });

    expect(res.status).toBe(422);
    const json = (await res.json()) as { error: string; message: string; status: string };
    expect(json.error).toBe("invalid_state");
    expect(json.status).toBe("abandoned");
    expect(json.message).toContain("Accept a submission first");
    expect(verifyPayoutTxidMock).not.toHaveBeenCalled();
    expect(recordMemberPaymentsMock).not.toHaveBeenCalled();
  });
});

describe("POST /api/bounties/[id]/paid: team payouts", () => {
  const TEAM = [member(WINNER_BTC, WINNER_STX, 2500), member(PARTNER_BTC, PARTNER_STX, 2500)];

  it("asks the verifier for every unpaid member at their own share", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, TEAM]]));
    verifyPayoutTxidMock.mockResolvedValue({
      ok: true,
      canonicalTxid: TXID,
      blockTimeIso,
      matched: [{ btcAddress: WINNER_BTC, stxAddress: WINNER_STX, eventIndex: 0, amount: 2500 }],
      underpaid: [],
    });
    recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [WINNER_BTC], bountyPaid: false });

    await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });

    expect(verifyPayoutTxidMock.mock.calls[0][0].recipients).toEqual([
      { btcAddress: WINNER_BTC, stxAddress: WINNER_STX, amountSats: 2500 },
      { btcAddress: PARTNER_BTC, stxAddress: PARTNER_STX, amountSats: 2500 },
    ]);
  });

  it("paying only the lead leaves the bounty unpaid and names who is still owed", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    listMembersMock
      .mockResolvedValueOnce(new Map([[SUBMISSION_ID, TEAM]]))
      .mockResolvedValueOnce(
        new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 2500, TXID), TEAM[1]]]])
      );
    verifyPayoutTxidMock.mockResolvedValue({
      ok: true,
      canonicalTxid: TXID,
      blockTimeIso,
      matched: [{ btcAddress: WINNER_BTC, stxAddress: WINNER_STX, eventIndex: 0, amount: 5000 }],
      underpaid: [],
    });
    recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [WINNER_BTC], bountyPaid: false });

    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as {
      bounty: { status: string };
      payout: { membersPaid: number; membersTotal: number; unpaid: { btcAddress: string; amountSats: number }[] };
      message: string;
    };
    expect(json.bounty.status).toBe("winner-announced");
    expect(json.payout).toMatchObject({ membersPaid: 1, membersTotal: 2 });
    expect(json.payout.unpaid).toEqual([{ btcAddress: PARTNER_BTC, stxAddress: PARTNER_STX, amountSats: 2500 }]);
    expect(json.message).toContain(PARTNER_STX);
  });

  it("paidMembers lists only the members this call recorded", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, TEAM]]));
    verifyPayoutTxidMock.mockResolvedValue({
      ok: true,
      canonicalTxid: TXID,
      blockTimeIso,
      matched: [
        { btcAddress: WINNER_BTC, stxAddress: WINNER_STX, eventIndex: 0, amount: 2500 },
        { btcAddress: PARTNER_BTC, stxAddress: PARTNER_STX, eventIndex: 2, amount: 2500 },
      ],
      underpaid: [],
    });
    // The lead was already recorded by a concurrent call with another txid.
    recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [PARTNER_BTC], bountyPaid: true });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    const json = (await res.json()) as { paidMembers: { btcAddress: string }[] };
    expect(json.paidMembers.map((m) => m.btcAddress)).toEqual([PARTNER_BTC]);
  });

  it("a retry of a recorded txid re-verifies while members are unpaid, and answers already recorded if it adds nobody", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(
      new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 2500, TXID), member(PARTNER_BTC, PARTNER_STX, 2500)]]])
    );
    verifyPayoutTxidMock.mockResolvedValue({ ok: false, code: "WRONG_RECIPIENT", message: "no unpaid member" });
    // Sent without the 0x prefix: still the same txid.
    const res = await POST(paidRequest(TXID.slice(2)), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(verifyPayoutTxidMock).toHaveBeenCalled(); // the partner might be in the same tx
    expect(res.status).toBe(200);
    const json = (await res.json()) as { alreadyRecorded: boolean; paidMembers: { btcAddress: string }[] };
    expect(json.alreadyRecorded).toBe(true);
    expect(json.paidMembers.map((m) => m.btcAddress)).toEqual([WINNER_BTC]);
  });

  it("a retry of a recorded txid during a Hiro outage answers already recorded, not 503", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(
      new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 2500, TXID), member(PARTNER_BTC, PARTNER_STX, 2500)]]])
    );
    verifyPayoutTxidMock.mockResolvedValue({ ok: false, code: "HIRO_UNREACHABLE", message: "down" });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { alreadyRecorded: boolean }).alreadyRecorded).toBe(true);
  });

  it("a partly read tx does not tell the poster to pay members it may already pay (#1157)", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    listMembersMock
      .mockResolvedValueOnce(new Map([[SUBMISSION_ID, TEAM]]))
      .mockResolvedValueOnce(
        new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 2500, TXID), TEAM[1]]]])
      );
    verifyPayoutTxidMock.mockResolvedValue({
      ok: true,
      canonicalTxid: TXID,
      blockTimeIso,
      matched: [{ btcAddress: WINNER_BTC, stxAddress: WINNER_STX, eventIndex: 0, amount: 2500 }],
      underpaid: [],
      eventsIncomplete: "retryable",
    });
    recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [WINNER_BTC], bountyPaid: false });

    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { message: string; eventsIncomplete?: boolean; retryAfterSeconds?: number };
    expect(json.eventsIncomplete).toBe(true);
    expect(json.retryAfterSeconds).toBeGreaterThan(0);
    expect(res.headers.get("Retry-After")).toBe(String(json.retryAfterSeconds));
    expect(json.message).not.toMatch(/Send each with memo/);
    expect(json.message).toMatch(/same txid/);
  });

  it("a retry during a Hiro outage says the rest of the tx is unchecked, not that members are owed (#1157)", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(
      new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 2500, TXID), member(PARTNER_BTC, PARTNER_STX, 2500)]]])
    );
    verifyPayoutTxidMock.mockResolvedValue({ ok: false, code: "RATE_LIMITED", message: "slow down", retryAfterSeconds: 7 });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { alreadyRecorded: boolean; message: string; eventsIncomplete?: boolean; retryAfterSeconds?: number };
    expect(json.alreadyRecorded).toBe(true);
    expect(json.eventsIncomplete).toBe(true);
    expect(json.retryAfterSeconds).toBe(7);
    expect(json.message).not.toMatch(/still owed/);
  });

  it("a tx whose events can never all be read says to report it, not to retry forever", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    listMembersMock
      .mockResolvedValueOnce(new Map([[SUBMISSION_ID, TEAM]]))
      .mockResolvedValueOnce(
        new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 2500, TXID), TEAM[1]]]])
      );
    verifyPayoutTxidMock.mockResolvedValue({
      ok: true,
      canonicalTxid: TXID,
      blockTimeIso,
      matched: [{ btcAddress: WINNER_BTC, stxAddress: WINNER_STX, eventIndex: 0, amount: 2500 }],
      underpaid: [],
      eventsIncomplete: "final",
    });
    recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [WINNER_BTC], bountyPaid: false });

    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { message: string; eventsIncomplete?: boolean; retryAfterSeconds?: number };
    expect(json.eventsIncomplete).toBe(true);
    expect(json.retryAfterSeconds).toBeUndefined();
    expect(res.headers.get("Retry-After")).toBeNull();
    expect(json.message).not.toMatch(/Retry POST|Send each with memo/);
    expect(json.message).toMatch(/report the txid/);
  });

  it("a retry that hits EVENTS_TRUNCATED on a recorded txid says to report it, not to retry", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(
      new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 2500, TXID), member(PARTNER_BTC, PARTNER_STX, 2500)]]])
    );
    verifyPayoutTxidMock.mockResolvedValue({ ok: false, code: "EVENTS_TRUNCATED", message: "too long" });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { alreadyRecorded: boolean; message: string; eventsIncomplete?: boolean; retryAfterSeconds?: number };
    expect(json.alreadyRecorded).toBe(true);
    expect(json.eventsIncomplete).toBe(true);
    expect(json.retryAfterSeconds).toBeUndefined();
    expect(json.message).not.toMatch(/Retry POST|still owed/);
    expect(json.message).toMatch(/report the txid/);
  });

  it("a concurrent call on a partly read tx does not call the unread members owed", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    listMembersMock
      .mockResolvedValueOnce(new Map([[SUBMISSION_ID, TEAM]]))
      .mockResolvedValue(new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 2500, TXID), TEAM[1]]]]));
    verifyPayoutTxidMock.mockResolvedValue({
      ok: true,
      canonicalTxid: TXID,
      blockTimeIso,
      matched: [{ btcAddress: WINNER_BTC, stxAddress: WINNER_STX, eventIndex: 0, amount: 2500 }],
      underpaid: [],
      eventsIncomplete: "retryable",
    });
    recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [], bountyPaid: false });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { alreadyRecorded: boolean; message: string; eventsIncomplete?: boolean };
    expect(json.alreadyRecorded).toBe(true);
    expect(json.eventsIncomplete).toBe(true);
    expect(json.message).not.toMatch(/still owed/);
  });

  it("a concurrent call that recorded the same txid first gives already recorded, not 409", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    listMembersMock
      .mockResolvedValueOnce(new Map([[SUBMISSION_ID, SOLO_TEAM]]))
      .mockResolvedValue(new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 5000, TXID)]]]));
    verifyPayoutTxidMock.mockResolvedValue(verifiedSolo(blockTimeIso));
    recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [], bountyPaid: false });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { alreadyRecorded: boolean }).alreadyRecorded).toBe(true);
  });

  it("a retry of the txid that completed the payout answers already recorded, without calling Hiro", async () => {
    getBountyMock.mockResolvedValue(makeBounty({ paidAt: new Date().toISOString(), paidTxid: TXID }));
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, [member(WINNER_BTC, WINNER_STX, 5000, TXID)]]]));
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { alreadyRecorded: boolean }).alreadyRecorded).toBe(true);
    expect(verifyPayoutTxidMock).not.toHaveBeenCalled();
  });

  it("answers 409 already_paid once every member is paid, without calling Hiro", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    // Paid by other txids; this one is new.
    listMembersMock.mockResolvedValue(
      new Map([[SUBMISSION_ID, TEAM.map((m, i) => ({ ...m, paidTxid: `0xother${i}` }))]])
    );
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("already_paid");
    expect(verifyPayoutTxidMock).not.toHaveBeenCalled();
  });

  it("answers 409 already_paid for a bounty that is already paid", async () => {
    getBountyMock.mockResolvedValue(makeBounty({ paidAt: new Date().toISOString(), paidTxid: TXID }));
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("already_paid");
    expect(verifyPayoutTxidMock).not.toHaveBeenCalled();
  });

  it("answers 409 when a unique index refuses the payment record", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    verifyPayoutTxidMock.mockResolvedValue(verifiedSolo(blockTimeIso));
    recordMemberPaymentsMock.mockRejectedValue(
      new Error("D1_ERROR: UNIQUE constraint failed: bounty_submission_members.paid_txid, bounty_submission_members.paid_event_index")
    );
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe("txid_already_redeemed");
  });

  it("answers 500, not a duplicate, when recording fails for another reason", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    verifyPayoutTxidMock.mockResolvedValue(verifiedSolo(blockTimeIso));
    recordMemberPaymentsMock.mockRejectedValue(new Error("D1_ERROR: database is locked"));
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(500);
  });

  it("stores a missing event index as -1 so the per-transfer unique index still applies", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    verifyPayoutTxidMock.mockResolvedValue({
      ...verifiedSolo(blockTimeIso),
      matched: [{ btcAddress: WINNER_BTC, stxAddress: WINNER_STX, eventIndex: null, amount: 5000 }],
    });
    await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(recordMemberPaymentsMock.mock.calls[0][1].payments).toEqual([
      { btcAddress: WINNER_BTC, eventIndex: -1, amountSats: 5000 },
    ]);
  });
});

describe("POST /api/bounties/[id]/paid: partly read payout marker for the detail view (#1165)", () => {
  const TEAM = [member(WINNER_BTC, WINNER_STX, 2500), member(PARTNER_BTC, PARTNER_STX, 2500)];
  const LEAD_PAID = [member(WINNER_BTC, WINNER_STX, 2500, TXID), TEAM[1]];

  function verifiedLead(eventsIncomplete?: "retryable" | "final") {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    listMembersMock
      .mockResolvedValueOnce(new Map([[SUBMISSION_ID, TEAM]]))
      .mockResolvedValue(new Map([[SUBMISSION_ID, LEAD_PAID]]));
    verifyPayoutTxidMock.mockResolvedValue({
      ok: true,
      canonicalTxid: TXID,
      blockTimeIso,
      matched: [{ btcAddress: WINNER_BTC, stxAddress: WINNER_STX, eventIndex: 0, amount: 2500 }],
      underpaid: [],
      ...(eventsIncomplete && { eventsIncomplete }),
    });
    recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [WINNER_BTC], bountyPaid: false });
  }

  it("stores the marker before recording, so the detail never lists the unread members as owed", async () => {
    verifiedLead("retryable");
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    expect(markPayoutUnreadMock).toHaveBeenCalledTimes(1);
    expect(markPayoutUnreadMock.mock.calls[0][1]).toMatchObject({
      submissionId: SUBMISSION_ID,
      txid: TXID,
      final: false,
    });
    expect(markPayoutUnreadMock.mock.invocationCallOrder[0]).toBeLessThan(
      recordMemberPaymentsMock.mock.invocationCallOrder[0]
    );
    expect(clearPayoutUnreadMock).not.toHaveBeenCalled();
  });

  it("marks a read that can never complete as final", async () => {
    verifiedLead("final");
    await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(markPayoutUnreadMock.mock.calls[0][1]).toMatchObject({ submissionId: SUBMISSION_ID, txid: TXID, final: true });
  });

  it("stores no marker when the partial read already found every unpaid member", async () => {
    const bounty = makeBounty();
    const blockTimeIso = new Date(Date.parse(bounty.acceptedAt!) + 3_600_000).toISOString();
    getBountyMock.mockResolvedValue(bounty);
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, LEAD_PAID]]));
    verifyPayoutTxidMock.mockResolvedValue({
      ok: true,
      canonicalTxid: TXID,
      blockTimeIso,
      matched: [{ btcAddress: PARTNER_BTC, stxAddress: PARTNER_STX, eventIndex: 2, amount: 2500 }],
      underpaid: [],
      eventsIncomplete: "retryable",
    });
    recordMemberPaymentsMock.mockResolvedValue({ recordedMembers: [PARTNER_BTC], bountyPaid: true });
    await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(markPayoutUnreadMock).not.toHaveBeenCalled();
  });

  it("records nothing when the marker cannot be stored, and answers a retryable 503 that says not to pay", async () => {
    verifiedLead("retryable");
    markPayoutUnreadMock.mockRejectedValue(new Error("D1_ERROR: no such table: bounty_unread_payouts"));
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    const json = (await res.json()) as {
      code: string;
      eventsIncomplete?: boolean;
      retryAfterSeconds?: number;
      payout: { unpaid: { stxAddress: string }[] };
      message: string;
    };
    expect(json).toMatchObject({ code: "STORE_FAILED", eventsIncomplete: true, retryAfterSeconds: 5 });
    // Nothing was recorded, so every unpaid member is still listed, with the advice not to pay them.
    expect(json.payout.unpaid.map((u) => u.stxAddress)).toEqual([WINNER_STX, PARTNER_STX]);
    expect(json.message).toContain(PARTNER_STX);
    expect(json.message).toMatch(/Do not pay them again/);
    expect(json.message).toMatch(/same txid/);
    expect(recordMemberPaymentsMock).not.toHaveBeenCalled();
  });

  it("a complete read of the txid clears its marker after recording", async () => {
    verifiedLead();
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    expect(markPayoutUnreadMock).not.toHaveBeenCalled();
    expect(clearPayoutUnreadMock).toHaveBeenCalledWith({}, { submissionId: SUBMISSION_ID, txid: TXID });
    expect(clearPayoutUnreadMock.mock.invocationCallOrder[0]).toBeGreaterThan(
      recordMemberPaymentsMock.mock.invocationCallOrder[0]
    );
  });

  it("a failed clear still answers 200: the marker only holds back the payment hints", async () => {
    verifiedLead();
    clearPayoutUnreadMock.mockRejectedValue(new Error("D1_ERROR: database is locked"));
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
  });

  it("a retry that reads the whole tx and finds nobody else clears the marker", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, LEAD_PAID]]));
    verifyPayoutTxidMock.mockResolvedValue({ ok: false, code: "WRONG_RECIPIENT", message: "no unpaid member" });
    const res = await POST(paidRequest(TXID.slice(2)), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    expect(clearPayoutUnreadMock).toHaveBeenCalledWith({}, { submissionId: SUBMISSION_ID, txid: TXID.slice(2) });
  });

  it.each(["RATE_LIMITED", "HIRO_UNREACHABLE", "TX_NOT_FOUND", "TX_NOT_CONFIRMED"])(
    "a retry that cannot read the tx (%s) leaves the marker as it is",
    async (code) => {
      getBountyMock.mockResolvedValue(makeBounty());
      listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, LEAD_PAID]]));
      verifyPayoutTxidMock.mockResolvedValue({ ok: false, code, message: "unread" });
      await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
      expect(clearPayoutUnreadMock).not.toHaveBeenCalled();
      expect(markPayoutUnreadMock).not.toHaveBeenCalled();
    }
  );

  it("a full read that pays nobody clears the marker even when nothing was recorded for the txid", async () => {
    // A marker is stored before recording, so a failed record can leave one
    // behind for a txid that no member row names.
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, TEAM]]));
    verifyPayoutTxidMock.mockResolvedValue({ ok: false, code: "AMOUNT_TOO_LOW", message: "short" });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(400);
    expect(clearPayoutUnreadMock).toHaveBeenCalledWith({}, { submissionId: SUBMISSION_ID, txid: TXID });
  });

  it("a retry that finds the tx truncated for good turns its marker final", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, LEAD_PAID]]));
    verifyPayoutTxidMock.mockResolvedValue({ ok: false, code: "EVENTS_TRUNCATED", message: "too long" });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    expect(markPayoutUnreadMock).toHaveBeenCalledTimes(1);
    expect(markPayoutUnreadMock.mock.calls[0][1]).toMatchObject({ submissionId: SUBMISSION_ID, txid: TXID, final: true });
    expect(clearPayoutUnreadMock).not.toHaveBeenCalled();
    const json = (await res.json()) as { alreadyRecorded: boolean; eventsIncomplete?: boolean; message: string };
    expect(json.alreadyRecorded).toBe(true);
    expect(json.eventsIncomplete).toBe(true);
    expect(json.message).toMatch(/report the txid/);
  });

  it("a tx cut off before any member transfer is found stores a final marker when its events tie it to the bounty", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, TEAM]]));
    verifyPayoutTxidMock.mockResolvedValue({
      ok: false,
      code: "EVENTS_TRUNCATED",
      message: "too long",
      eventsUnread: true,
      linked: true,
    });
    const res = await POST(paidRequest(TXID.slice(2)), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(400);
    expect(((await res.json()) as { code: string }).code).toBe("EVENTS_TRUNCATED");
    expect(markPayoutUnreadMock).toHaveBeenCalledTimes(1);
    expect(markPayoutUnreadMock.mock.calls[0][1]).toMatchObject({
      submissionId: SUBMISSION_ID,
      txid: TXID.slice(2),
      final: true,
    });
    expect(recordMemberPaymentsMock).not.toHaveBeenCalled();
  });

  it("an EVENTS_TRUNCATED read whose marker cannot be stored answers a retryable 503, not the final 400", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, TEAM]]));
    verifyPayoutTxidMock.mockResolvedValue({
      ok: false,
      code: "EVENTS_TRUNCATED",
      message: "too long",
      eventsUnread: true,
      linked: true,
    });
    markPayoutUnreadMock.mockRejectedValue(new Error("D1_ERROR: database is locked"));
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(503);
    expect(res.headers.get("Retry-After")).toBe("5");
    const json = (await res.json()) as { code: string; eventsIncomplete?: boolean; message: string };
    expect(json.code).toBe("STORE_FAILED");
    expect(json.eventsIncomplete).toBe(true);
    expect(json.message).toMatch(/Do not pay them again/);
  });

  it("a truncated tx with nothing tying it to the bounty stores no marker (wrong txid must not hide the hints)", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, TEAM]]));
    verifyPayoutTxidMock.mockResolvedValue({
      ok: false,
      code: "EVENTS_TRUNCATED",
      message: "too long",
      eventsUnread: true,
      linked: false,
    });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(400);
    const json = (await res.json()) as { code: string; message: string };
    expect(json.code).toBe("EVENTS_TRUNCATED");
    expect(json.message).toMatch(/not taken as this bounty's payout/);
    expect(json.message).toContain(`BNTY:${BOUNTY_ID}`);
    expect(markPayoutUnreadMock).not.toHaveBeenCalled();
    // A marker an earlier unreadable page left for this txid goes too: 500 events read, none related.
    expect(clearPayoutUnreadMock).toHaveBeenCalledWith({}, { submissionId: SUBMISSION_ID, txid: TXID });
  });

  it("a truncated tx already recorded for a member keeps a final marker even with no link in the events", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, LEAD_PAID]]));
    verifyPayoutTxidMock.mockResolvedValue({
      ok: false,
      code: "EVENTS_TRUNCATED",
      message: "too long",
      eventsUnread: true,
      linked: false,
    });
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    expect(markPayoutUnreadMock.mock.calls[0][1]).toMatchObject({ txid: TXID, final: true });
  });

  it.each(["HIRO_UNREACHABLE", "RATE_LIMITED"])(
    "a later page that cannot be read (%s) before any member is found stores a non-final marker",
    async (code) => {
      getBountyMock.mockResolvedValue(makeBounty());
      listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, TEAM]]));
      verifyPayoutTxidMock.mockResolvedValue({
        ok: false,
        code,
        message: "Could not read the transaction events.",
        eventsUnread: true,
        linked: false,
        retryAfterSeconds: 7,
      });
      const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
      expect(res.status).toBe(code === "RATE_LIMITED" ? 429 : 503);
      expect(markPayoutUnreadMock).toHaveBeenCalledTimes(1);
      expect(markPayoutUnreadMock.mock.calls[0][1]).toMatchObject({
        submissionId: SUBMISSION_ID,
        txid: TXID,
        final: false,
      });
      const json = (await res.json()) as { message: string; eventsIncomplete?: boolean };
      expect(json.eventsIncomplete).toBe(true);
      expect(json.message).toMatch(/Do not pay them/);
      expect(json.message).toContain(PARTNER_STX);
      expect(recordMemberPaymentsMock).not.toHaveBeenCalled();
    }
  );

  it("a fully read payout does not say 'send each' while another txid's marker is set", async () => {
    verifiedLead();
    const OTHER = "0x" + "ab".repeat(32);
    listUnreadPayoutsMock.mockResolvedValue([{ txid: OTHER, final: false }]);
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { message: string; unreadPayouts?: { txid: string }[] };
    expect(json.unreadPayouts).toEqual([{ txid: OTHER, final: false }]);
    expect(json.message).not.toMatch(/Send each|Still owed/);
    expect(json.message).toMatch(/Do not pay them again/);
    expect(json.message).toContain(OTHER);
  });

  it("this txid's own marker (cleared by the full read) does not count as another one", async () => {
    verifiedLead();
    listUnreadPayoutsMock.mockResolvedValue([{ txid: TXID.toUpperCase().replace("0X", "0x"), final: false }]);
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    const json = (await res.json()) as { message: string; unreadPayouts?: unknown };
    expect(json.unreadPayouts).toBeUndefined();
    expect(json.message).toMatch(/Send each/);
  });

  it("fails closed when the markers cannot be read: no 'send each' advice", async () => {
    verifiedLead();
    listUnreadPayoutsMock.mockRejectedValue(new Error("D1_ERROR: database is locked"));
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { message: string; paymentsUnavailable?: boolean };
    expect(json.paymentsUnavailable).toBe(true);
    expect(json.message).not.toMatch(/Send each|Still owed/);
    expect(json.message).toMatch(/Do not pay them yet/);
  });

  it("an 'already recorded' retry does not list members as owed while another txid's marker is set", async () => {
    getBountyMock.mockResolvedValue(makeBounty());
    listMembersMock.mockResolvedValue(new Map([[SUBMISSION_ID, LEAD_PAID]]));
    verifyPayoutTxidMock.mockResolvedValue({ ok: false, code: "TX_NOT_FOUND", message: "not indexed" });
    const OTHER = "0x" + "cd".repeat(32);
    listUnreadPayoutsMock.mockResolvedValue([{ txid: OTHER, final: true }]);
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(200);
    const json = (await res.json()) as { alreadyRecorded: boolean; message: string; unreadPayouts?: unknown[] };
    expect(json.alreadyRecorded).toBe(true);
    expect(json.unreadPayouts).toHaveLength(1);
    expect(json.message).not.toMatch(/still owed/);
  });

  it("a complete read refused as txid_already_redeemed still clears the marker", async () => {
    verifiedLead();
    recordMemberPaymentsMock.mockRejectedValue(
      new Error("D1_ERROR: UNIQUE constraint failed: bounty_submission_members.paid_txid, bounty_submission_members.paid_event_index")
    );
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(409);
    expect(clearPayoutUnreadMock).toHaveBeenCalledWith({}, { submissionId: SUBMISSION_ID, txid: TXID });
  });

  it("a partial read refused as txid_already_redeemed keeps the marker", async () => {
    verifiedLead("retryable");
    recordMemberPaymentsMock.mockRejectedValue(
      new Error("D1_ERROR: UNIQUE constraint failed: bounty_submission_members.paid_txid, bounty_submission_members.paid_event_index")
    );
    const res = await POST(paidRequest(), { params: Promise.resolve({ id: BOUNTY_ID }) });
    expect(res.status).toBe(409);
    expect(clearPayoutUnreadMock).not.toHaveBeenCalled();
  });
});
