/** Unit tests for bounty team size bounds (#1154) and team payment guard (#1153). */
import { describe, expect, it, vi } from "vitest";
import { buildCreateMessage, validateCreateBounty, bountyTeamBounds } from "@/lib/bounty";
import { loadBountyDetail } from "@/lib/bounty/detail";

const POSTER_BTC = "bc1qq6hag67dl53wl99vzg42z8eyzfz2xlkvxechjp";
const MATE_BTC = "bc1qw508d6qejxtdg4y5r3zarvary0c5xw7kv8f3t4";
const POSTER_STX = "SP000000000000000000002Q6VF78";
const MATE_STX = "SP2J6ZY48GV1EZ5V2V5RB9MP66SW86PYKKNRV9EJ7";

function validCreate(overrides: Record<string, unknown> = {}) {
  const now = new Date();
  const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000).toISOString();
  return {
    posterBtcAddress: POSTER_BTC,
    title: "Build a team bounty feature",
    description: "Work together in a small team.",
    rewardSats: 10_000,
    expiresAt,
    signedAt: now.toISOString(),
    signature: "0".repeat(130),
    ...overrides,
  };
}

describe("bountyTeamBounds", () => {
  it("defaults to 1..5 when omitted", () => {
    expect(bountyTeamBounds({})).toEqual({ min: 1, max: 5 });
    expect(bountyTeamBounds({ teamMin: 2 })).toEqual({ min: 2, max: 5 });
    expect(bountyTeamBounds({ teamMax: 3 })).toEqual({ min: 1, max: 3 });
  });
});

describe("validateCreateBounty team bounds", () => {
  it("accepts valid teamMin and teamMax and omits them when unset", () => {
    const plain = validateCreateBounty(validCreate());
    expect(plain.errors).toBeUndefined();
    expect(plain.data?.teamMin).toBeUndefined();
    expect(plain.data?.teamMax).toBeUndefined();

    const bounded = validateCreateBounty(validCreate({ teamMin: 2, teamMax: 3 }));
    expect(bounded.errors).toBeUndefined();
    expect(bounded.data?.teamMin).toBe(2);
    expect(bounded.data?.teamMax).toBe(3);
  });

  it("rejects out-of-range, non-integer, and inverted bounds", () => {
    expect(validateCreateBounty(validCreate({ teamMin: 0 })).errors?.some((e) => e.field === "teamMin")).toBe(true);
    expect(validateCreateBounty(validCreate({ teamMax: 6 })).errors?.some((e) => e.field === "teamMax")).toBe(true);
    expect(validateCreateBounty(validCreate({ teamMin: 1.5 })).errors?.some((e) => e.field === "teamMin")).toBe(true);
    expect(validateCreateBounty(validCreate({ teamMin: 4, teamMax: 2 })).errors?.some((e) => e.field === "teamMin")).toBe(true);
    expect(validateCreateBounty(validCreate({ teamMax: 0 })).errors?.some((e) => e.field === "teamMax")).toBe(true);
  });
});

describe("buildCreateMessage team bounds", () => {
  const base = {
    posterBtcAddress: POSTER_BTC,
    title: "Title",
    description: "Desc",
    rewardSats: 1000,
    expiresAt: "2027-01-01T00:00:00.000Z",
    signedAt: "2026-12-30T00:00:00.000Z",
  };

  it("stays byte-identical when teamMin and teamMax are omitted", () => {
    expect(buildCreateMessage(base)).toBe(
      `AIBTC Bounty Create | ${POSTER_BTC} | Title | Desc | 1000 | 2027-01-01T00:00:00.000Z |  | 2026-12-30T00:00:00.000Z`
    );
  });

  it("appends | team:min-max when either bound is provided", () => {
    expect(buildCreateMessage({ ...base, teamMin: 2, teamMax: 3 })).toBe(
      `AIBTC Bounty Create | ${POSTER_BTC} | Title | Desc | 1000 | 2027-01-01T00:00:00.000Z |  | 2026-12-30T00:00:00.000Z | team:2-3`
    );
    expect(buildCreateMessage({ ...base, teamMin: 2 })).toMatch(/ \| team:2-5$/);
    expect(buildCreateMessage({ ...base, teamMax: 3 })).toMatch(/ \| team:1-3$/);
  });
});

describe("loadBountyDetail team payment guard", () => {
  it("returns payment: { split: true, see: 'payments' } on unpaid team wins", async () => {
    const now = new Date("2026-12-30T10:00:00.000Z");
    const bounty = {
      id: "mbounty1",
      posterBtcAddress: POSTER_BTC,
      posterStxAddress: POSTER_STX,
      title: "Team task",
      description: "Do it together",
      rewardSats: 10_000,
      submissionCount: 1,
      createdAt: "2026-12-20T00:00:00.000Z",
      expiresAt: "2026-12-29T00:00:00.000Z",
      acceptedSubmissionId: "sub1",
      acceptedAt: "2026-12-29T12:00:00.000Z",
      updatedAt: "2026-12-29T12:00:00.000Z",
    };

    const prepare = vi.fn((sql: string) => ({
      bind: () => ({
        all: async () => {
          if (sql.includes("FROM bounty_submissions")) {
            return {
              results: [
                {
                  id: "sub1",
                  bounty_id: "mbounty1",
                  submitter_btc_address: POSTER_BTC,
                  submitter_stx_address: POSTER_STX,
                  content_url: null,
                  message: "Done",
                  created_at: "2026-12-25T00:00:00.000Z",
                },
              ],
            };
          }
          if (sql.includes("FROM bounty_submission_members")) {
            return {
              results: [
                {
                  submission_id: "sub1",
                  bounty_id: "mbounty1",
                  member_btc_address: POSTER_BTC,
                  member_stx_address: POSTER_STX,
                  role: "lead",
                  share_sats: 5_000,
                  confirmed_at: "2026-12-25T00:00:00.000Z",
                  paid_txid: null,
                  paid_amount_sats: null,
                  paid_at: null,
                },
                {
                  submission_id: "sub1",
                  bounty_id: "mbounty1",
                  member_btc_address: MATE_BTC,
                  member_stx_address: MATE_STX,
                  role: "member",
                  share_sats: 5_000,
                  confirmed_at: "2026-12-25T00:01:00.000Z",
                  paid_txid: null,
                  paid_amount_sats: null,
                  paid_at: null,
                },
              ],
            };
          }
          return { results: [] };
        },
        first: async () => null,
      }),
    }));
    const db = { prepare } as unknown as D1Database;

    const detail = await loadBountyDetail(db, bounty, now);
    expect(detail.payments).toHaveLength(2);
    expect(detail.payment).toEqual({ split: true, see: "payments" });
  });
});
