import { describe, it, expect, beforeEach, vi } from "vitest";

// Detail reads go through the D1 layer, mocked here; the marker helpers
// themselves run for real against a recording D1 stub further down.
const listSubmissionsMock = vi.fn();
const listUnreadPayoutsMock = vi.fn();
vi.mock("../d1-helpers", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../d1-helpers")>();
  return {
    ...actual,
    listSubmissionsForBounty: (...args: unknown[]) => listSubmissionsMock(...args),
    withTeams: async (_db: unknown, subs: unknown[]) => subs,
    listUnreadPayouts: (...args: unknown[]) => listUnreadPayoutsMock(...args),
  };
});

import { loadBountyDetail } from "../detail";
import type { BountyRecord, BountySubmission, BountyTeamMember } from "../types";

const BOUNTY_ID = "mukrrrze1aaffcc1ff00";
const SUBMISSION_ID = "sub00000000000000001";
const TXID = "0x5b601f08468d72bc9091f5681414a098deb68b7613f30ef808d7a87cd6e33320";
const LEAD_BTC = "bc1qlead00000000000000000000000000000000000";
const LEAD_STX = "SP3FBR2AGK5H9QBDH3EEN6DF8EK8JY7RX8QJ5SVTE";
const PARTNER_BTC = "bc1qpartner000000000000000000000000000000000";
const PARTNER_STX = "SP229F3KDGJJ79DMAPHKYQD6KF6DXM2NPAKHZ51HR";

function member(btcAddress: string, stxAddress: string, paidTxid?: string): BountyTeamMember {
  return {
    btcAddress,
    stxAddress,
    role: btcAddress === LEAD_BTC ? "lead" : "member",
    shareSats: 2500,
    confirmed: true,
    ...(paidTxid && { paidTxid, paidAt: new Date().toISOString() }),
  };
}

function winningEntry(team: BountyTeamMember[]): BountySubmission {
  return {
    id: SUBMISSION_ID,
    bountyId: BOUNTY_ID,
    submitterBtcAddress: LEAD_BTC,
    submitterStxAddress: LEAD_STX,
    message: "work",
    createdAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    team,
  };
}

function acceptedBounty(): BountyRecord {
  const acceptedAt = new Date(Date.now() - 86_400_000).toISOString();
  return {
    id: BOUNTY_ID,
    posterBtcAddress: "bc1qposter",
    posterStxAddress: "SPPOSTER",
    title: "t",
    description: "d",
    rewardSats: 5000,
    submissionCount: 1,
    createdAt: new Date(Date.now() - 5 * 86_400_000).toISOString(),
    expiresAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
    acceptedSubmissionId: SUBMISSION_ID,
    acceptedAt,
    updatedAt: acceptedAt,
  };
}

const DB = {} as D1Database;

beforeEach(() => {
  vi.clearAllMocks();
  listUnreadPayoutsMock.mockResolvedValue([]);
});

describe("loadBountyDetail: a partly read team payout (#1165)", () => {
  it("leaves out of payments the members a partly read txid may already pay", async () => {
    listSubmissionsMock.mockResolvedValue({
      submissions: [winningEntry([member(LEAD_BTC, LEAD_STX, TXID), member(PARTNER_BTC, PARTNER_STX)])],
      total: 1,
    });
    listUnreadPayoutsMock.mockResolvedValue([{ txid: TXID, final: false }]);

    const detail = await loadBountyDetail(DB, acceptedBounty());

    expect(listUnreadPayoutsMock).toHaveBeenCalledWith(DB, SUBMISSION_ID);
    expect(detail.status).toBe("winner-announced");
    // Still unpaid on record, but not something to pay now.
    expect(detail.payout?.unpaid.map((u) => u.btcAddress)).toEqual([PARTNER_BTC]);
    expect(detail.payments).toEqual([]);
    expect(detail.payment).toBeUndefined();
    expect(detail.unreadPayouts).toEqual([{ txid: TXID, final: false }]);
  });

  it("lists the unpaid members again once no partly read txid is on record", async () => {
    listSubmissionsMock.mockResolvedValue({
      submissions: [winningEntry([member(LEAD_BTC, LEAD_STX, TXID), member(PARTNER_BTC, PARTNER_STX)])],
      total: 1,
    });

    const detail = await loadBountyDetail(DB, acceptedBounty());

    expect(detail.payments?.map((p) => p.recipientStxAddress)).toEqual([PARTNER_STX]);
    expect(detail.unreadPayouts).toBeUndefined();
  });

  it("fails closed when the markers cannot be read: no payments, flagged, rest of the detail intact", async () => {
    listSubmissionsMock.mockResolvedValue({
      submissions: [winningEntry([member(LEAD_BTC, LEAD_STX, TXID), member(PARTNER_BTC, PARTNER_STX)])],
      total: 1,
    });
    listUnreadPayoutsMock.mockRejectedValue(new Error("D1_ERROR: no such table: bounty_unread_payouts"));

    const detail = await loadBountyDetail(DB, acceptedBounty());

    expect(detail.status).toBe("winner-announced");
    expect(detail.winner?.submissionId).toBe(SUBMISSION_ID);
    expect(detail.payout?.unpaid.map((u) => u.btcAddress)).toEqual([PARTNER_BTC]);
    expect(detail.payments).toEqual([]);
    expect(detail.payment).toBeUndefined();
    expect(detail.paymentsUnavailable).toBe(true);
    expect(detail.unreadPayouts).toBeUndefined();
  });

  it("does not read the markers when nobody is left unpaid", async () => {
    listSubmissionsMock.mockResolvedValue({
      submissions: [winningEntry([member(LEAD_BTC, LEAD_STX, TXID), member(PARTNER_BTC, PARTNER_STX, "0xother")])],
      total: 1,
    });

    const detail = await loadBountyDetail(DB, acceptedBounty());

    expect(listUnreadPayoutsMock).not.toHaveBeenCalled();
    expect(detail.unreadPayouts).toBeUndefined();
  });
});

describe("unread payout markers", () => {
  function recordingDb(rows: unknown[] = []) {
    const calls: { sql: string; args: unknown[] }[] = [];
    const db = {
      prepare: (sql: string) => ({
        bind: (...args: unknown[]) => {
          calls.push({ sql, args });
          return {
            run: async () => ({ meta: { changes: 1 } }),
            all: async () => ({ results: rows }),
          };
        },
      }),
    } as unknown as D1Database;
    return { db, calls };
  }

  it("stores one marker per submission and txid, keyed on the 0x-lowercase txid", async () => {
    const { markPayoutUnread } = await vi.importActual<typeof import("../d1-helpers")>("../d1-helpers");
    const { db, calls } = recordingDb();
    await markPayoutUnread(db, {
      submissionId: SUBMISSION_ID,
      txid: TXID.slice(2).toUpperCase(),
      final: true,
      markedAt: "2026-12-03T00:00:00.000Z",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/INSERT INTO bounty_unread_payouts/);
    expect(calls[0].sql).toMatch(/ON CONFLICT \(submission_id, txid\) DO UPDATE/);
    expect(calls[0].args).toEqual([SUBMISSION_ID, TXID, 1, "2026-12-03T00:00:00.000Z"]);
  });

  it("clears the marker of the same txid however it is spelled", async () => {
    const { clearPayoutUnread } = await vi.importActual<typeof import("../d1-helpers")>("../d1-helpers");
    const { db, calls } = recordingDb();
    await clearPayoutUnread(db, { submissionId: SUBMISSION_ID, txid: TXID.slice(2).toUpperCase() });
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/DELETE FROM bounty_unread_payouts/);
    expect(calls[0].args).toEqual([SUBMISSION_ID, TXID]);
  });

  it("reads the markers of one submission", async () => {
    const { listUnreadPayouts } = await vi.importActual<typeof import("../d1-helpers")>("../d1-helpers");
    const { db, calls } = recordingDb([
      { txid: TXID, final: 0 },
      { txid: "0xabc", final: 1 },
    ]);
    expect(await listUnreadPayouts(db, SUBMISSION_ID)).toEqual([
      { txid: TXID, final: false },
      { txid: "0xabc", final: true },
    ]);
    expect(calls[0].args).toEqual([SUBMISSION_ID]);
  });
});
