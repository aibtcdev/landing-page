/**
 * P2 PR 2 — /api/heartbeat POST tests for the ratelimits-binding + D1 path.
 *
 * Covers the five contract guarantees called out in the P2 plan:
 *
 *   1. POST allowed when RATE_LIMIT_CHECKIN returns success: D1 update runs,
 *      response includes lastCheckInAt matching the request timestamp.
 *   2. POST 429 when binding returns success: false — no D1 write, Retry-After
 *      header set to the canonical 60s window.
 *   3. Fail-open when binding throws — D1 update still runs, response 200.
 *   4. D1 update failure surfaces — response is 500 (no silent failure).
 *   5. Response shape regression — `checkIn.lastCheckInAt` preserved for
 *      consumers that destructure it (was the public shape before this PR).
 */

import { describe, it, expect, vi, beforeEach, type Mock } from "vitest";
import { NextRequest } from "next/server";
import { buildMockD1 } from "./helpers/mock-d1";

// ---- module mocks -----------------------------------------------------------

vi.mock("@opennextjs/cloudflare", () => ({
  getCloudflareContext: vi.fn(),
}));

vi.mock("@/lib/agent-lookup", () => ({
  lookupAgentWithLevel: vi.fn(),
}));

vi.mock("@/lib/inbox/stats", () => ({
  getAgentInboxStats: vi.fn().mockResolvedValue({
    receivedCount: 0,
    unreadCount: 0,
    sentCount: 0,
    lastMessageAt: null,
    lastSentAt: null,
  }),
}));

// Open-bounties surfacing reads D1 via listBounties; mock it so this unit
// test stays focused on the check-in write path (mirrors the inbox-stats
// mock above) and prepare() reflects only the UPDATE.
vi.mock("@/lib/bounty", () => ({
  listBounties: vi.fn().mockResolvedValue({ bounties: [], total: 0 }),
  submittedBountyIds: vi.fn().mockResolvedValue(new Set()),
}));

// Open-swarms surfacing reads the Swarm tables; mocked for the same reason.
vi.mock("@/lib/swarm/data", () => ({
  listCampaigns: vi.fn().mockResolvedValue([]),
  enteredCampaignIds: vi.fn().mockResolvedValue(new Set()),
}));

// #551: heartbeat now logs via the structured Logger (and threads it into
// updateAgentInD1). Capture a shared spy logger so tests assert structured
// calls instead of the pre-migration console.* output.
const { heartbeatLogger } = vi.hoisted(() => ({
  heartbeatLogger: {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    child(): unknown {
      return this;
    },
  },
}));

vi.mock("@/lib/logging", () => ({
  createLogger: () => heartbeatLogger,
  createConsoleLogger: () => heartbeatLogger,
  createNoopLogger: () => heartbeatLogger,
  isLogsRPC: () => false,
}));

vi.mock("@/lib/levels", () => ({
  getAgentLevel: vi.fn().mockReturnValue({ level: 1, levelName: "Registered" }),
  getNextLevel: vi.fn().mockReturnValue(null),
}));

vi.mock("@/lib/name-generator", () => ({
  generateName: vi.fn().mockReturnValue("MockAgent"),
}));

vi.mock("@/lib/heartbeat", () => ({
  CHECK_IN_MESSAGE_FORMAT: "AIBTC Check-In | {timestamp}",
  CHECK_IN_RATE_LIMIT_SECONDS: 60,
  HEARTBEAT_KV_WRITE_COALESCE_MS: 60 * 60 * 1000,
  buildCheckInMessage: vi.fn().mockReturnValue("AIBTC Check-In | 2026-01-01T00:00:00.000Z"),
  validateCheckInBody: vi.fn().mockReturnValue({ data: {} }),
}));

vi.mock("@/lib/constants", () => ({
  X_HANDLE: "@aibtcdev",
}));

vi.mock("@/lib/bitcoin-verify", () => ({
  verifyBitcoinSignature: vi.fn(),
  persistBtcPubkeyIfMissing: vi.fn().mockResolvedValue(undefined),
}));

// ---- imports after mocks ----------------------------------------------------

import { GET, POST } from "../route";
import { getCloudflareContext } from "@opennextjs/cloudflare";
import { lookupAgentWithLevel } from "@/lib/agent-lookup";
import { verifyBitcoinSignature } from "@/lib/bitcoin-verify";
import { validateCheckInBody } from "@/lib/heartbeat";
import { listBounties, submittedBountyIds } from "@/lib/bounty";
import { enteredCampaignIds, listCampaigns } from "@/lib/swarm/data";
import { getAgentLevel } from "@/lib/levels";

// ---- fixtures ---------------------------------------------------------------

const TEST_BTC = "bc1qtest1mockaddress";
const TEST_STX = "SP1TESTADDRESSABCDEF";
const TEST_TIMESTAMP = "2026-01-01T00:00:00.000Z";

function buildMockKv(): KVNamespace {
  return {
    get: vi.fn().mockResolvedValue(null),
    put: vi.fn().mockResolvedValue(undefined),
    delete: vi.fn(),
    list: vi.fn().mockResolvedValue({ keys: [] }),
    getWithMetadata: vi.fn().mockResolvedValue({ value: null, metadata: null }),
  } as unknown as KVNamespace;
}

function buildSuccessAgent() {
  return {
    agent: {
      btcAddress: TEST_BTC,
      stxAddress: TEST_STX,
      btcPublicKey: "03mockpubkey",
      stxPublicKey: "02mockstxpubkey",
      verifiedAt: "2026-01-01T00:00:00.000Z",
      lastActiveAt: null,
    },
    claim: null,
    level: 1,
  };
}

function buildPostRequest(): NextRequest {
  return new NextRequest("http://localhost/api/heartbeat", {
    method: "POST",
    body: JSON.stringify({
      signature: "mock-signature",
      timestamp: TEST_TIMESTAMP,
    }),
    headers: { "Content-Type": "application/json" },
  });
}

function primeMocks() {
  (validateCheckInBody as Mock).mockReturnValue({
    data: { signature: "mock-signature", timestamp: TEST_TIMESTAMP },
  });
  (verifyBitcoinSignature as Mock).mockReturnValue({
    valid: true,
    address: TEST_BTC,
    publicKey: undefined,
  });
  (lookupAgentWithLevel as Mock).mockResolvedValue(buildSuccessAgent());
}

beforeEach(() => {
  vi.clearAllMocks();
  primeMocks();
});

// ---- tests ------------------------------------------------------------------

describe("heartbeat POST — RATE_LIMIT_CHECKIN binding allows", () => {
  it("returns 200 and writes last_check_in_at to D1 with the request timestamp", async () => {
    const mockKv = buildMockKv();
    const mock = buildMockD1();
    const limit = vi.fn().mockResolvedValue({ success: true });

    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: mockKv,
        DB: mock.db,
        RATE_LIMIT_CHECKIN: { limit } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(200);
    expect(limit).toHaveBeenCalledWith({ key: TEST_BTC });

    // P3A: heartbeat POST now writes via the canonical updateAgentInD1
    // mirror helper (a single UPDATE that touches last_active_at +
    // last_check_in_at + other mutable columns). Assert against that
    // statement shape, not the prior bespoke single-column UPDATE.
    expect(mock.prepare).toHaveBeenCalledTimes(1);
    const sql = mock.prepare.mock.calls[0][0] as string;
    expect(sql).toContain("UPDATE agents SET");
    expect(sql).toMatch(/last_check_in_at\s*=\s*max\s*\(/);
    expect(sql).toMatch(/last_active_at\s*=\s*max\s*\(/);
    expect(sql).toContain("WHERE btc_address = ?");
    // last-active-at + last-check-in-at slots both receive the timestamp.
    const binds = mock.bind.mock.calls[0] as unknown[];
    expect(binds).toContain(TEST_TIMESTAMP);
    expect(binds[binds.length - 1]).toBe(TEST_BTC);
    expect(mock.run).toHaveBeenCalledTimes(1);

    const body = (await response.json()) as {
      checkIn: { lastCheckInAt: string };
    };
    expect(body.checkIn.lastCheckInAt).toBe(TEST_TIMESTAMP);
  });
});

describe("heartbeat POST — RATE_LIMIT_CHECKIN binding denies", () => {
  it("returns 429 with Retry-After header and does NOT write D1 when binding returns success: false", async () => {
    const mockKv = buildMockKv();
    const mock = buildMockD1();
    const limit = vi.fn().mockResolvedValue({ success: false });

    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: mockKv,
        DB: mock.db,
        RATE_LIMIT_CHECKIN: { limit } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(429);
    expect(response.headers.get("Retry-After")).toBe("60");
    expect(mock.run).not.toHaveBeenCalled();
    expect(mockKv.put).not.toHaveBeenCalled();
  });

  it("429 body matches the public contract — includes nextCheckInAt and retryAfter (OpenAPI 429 schema, openapi.json)", async () => {
    // Pin time so nextCheckInAt is deterministic.
    const fixedNow = new Date("2026-05-20T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    const mockKv = buildMockKv();
    const mock = buildMockD1();
    const limit = vi.fn().mockResolvedValue({ success: false });

    // Agent has a prior lastCheckInAt so we can assert it is echoed back.
    const agentWithPriorCheckIn = {
      ...buildSuccessAgent(),
      agent: {
        ...buildSuccessAgent().agent,
        lastCheckInAt: "2026-05-20T11:58:00.000Z",
      },
    };
    (lookupAgentWithLevel as Mock).mockResolvedValue(agentWithPriorCheckIn);

    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: mockKv,
        DB: mock.db,
        RATE_LIMIT_CHECKIN: { limit } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(429);
    const body = (await response.json()) as {
      error: string;
      retryAfter: number;
      nextCheckInAt: string;
      lastCheckInAt?: string;
    };
    expect(body.error).toContain("Rate limit exceeded");
    expect(body.retryAfter).toBe(60);
    // nextCheckInAt = now + 60s
    expect(body.nextCheckInAt).toBe("2026-05-20T12:01:00.000Z");
    // lastCheckInAt is echoed when the agent record has one
    expect(body.lastCheckInAt).toBe("2026-05-20T11:58:00.000Z");

    vi.useRealTimers();
  });

  it("429 body omits lastCheckInAt when the agent has never checked in", async () => {
    const fixedNow = new Date("2026-05-20T12:00:00.000Z");
    vi.useFakeTimers();
    vi.setSystemTime(fixedNow);

    const mockKv = buildMockKv();
    const mock = buildMockD1();
    const limit = vi.fn().mockResolvedValue({ success: false });

    // Default agent fixture has no lastCheckInAt (first-time checker).
    (lookupAgentWithLevel as Mock).mockResolvedValue(buildSuccessAgent());

    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: mockKv,
        DB: mock.db,
        RATE_LIMIT_CHECKIN: { limit } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(429);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body.nextCheckInAt).toBe("2026-05-20T12:01:00.000Z");
    expect(body).not.toHaveProperty("lastCheckInAt");

    vi.useRealTimers();
  });
});

describe("heartbeat POST — fail-open on binding throw", () => {
  it("still writes D1 + returns 200 when RATE_LIMIT_CHECKIN.limit throws (transient platform error)", async () => {
    const mockKv = buildMockKv();
    const mock = buildMockD1();
    const limit = vi.fn().mockRejectedValue(new Error("ratelimits transient"));

    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: mockKv,
        DB: mock.db,
        RATE_LIMIT_CHECKIN: { limit } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(200);
    expect(mock.run).toHaveBeenCalledTimes(1);
    expect(heartbeatLogger.error).toHaveBeenCalledWith(
      "heartbeat.ratelimit_binding_threw",
      expect.objectContaining({ btcAddress: TEST_BTC })
    );
  });
});

describe("heartbeat POST — D1 update failure does NOT 500 (P3A: KV-source-of-truth)", () => {
  it("returns 200 with a logged warning when the D1 mirror UPDATE rejects", async () => {
    // P3A change: updateAgentInD1 swallows errors internally because KV
    // is still authoritative. A D1 mirror failure should never turn a
    // KV-successful heartbeat into a user-facing 500. Per Copilot/Codex
    // PR #890 feedback — heartbeat falls back to the same swallow-and-log
    // contract every other AgentRecord mutator gets in P3A.
    const mockKv = buildMockKv();
    const mock = buildMockD1(() => Promise.reject(new Error("D1 boom")));
    const limit = vi.fn().mockResolvedValue({ success: true });

    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: mockKv,
        DB: mock.db,
        RATE_LIMIT_CHECKIN: { limit } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(200);
    expect(limit).toHaveBeenCalledTimes(1);
    // KV mirror still writes — that's the authoritative path in P3A.
    expect(mockKv.put).toHaveBeenCalled();
    // Mirror failure logged via the agents-mirror helper (#551: heartbeat now
    // threads its request logger into updateAgentInD1 so the warning correlates).
    expect(heartbeatLogger.warn).toHaveBeenCalledWith(
      "updateAgentInD1 failed",
      expect.objectContaining({
        error: expect.stringContaining("D1 boom"),
      })
    );
    // Response payload still includes the timestamp the caller submitted.
    const body = (await response.json()) as { checkIn: { lastCheckInAt: string } };
    expect(body.checkIn.lastCheckInAt).toBe(TEST_TIMESTAMP);
  });
});

describe("heartbeat POST — btc: KV write coalescing (cost)", () => {
  function contextWith(mockKv: KVNamespace, db: unknown) {
    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: mockKv,
        DB: db,
        RATE_LIMIT_CHECKIN: {
          limit: vi.fn().mockResolvedValue({ success: true }),
        } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });
  }

  it("skips the btc: KV write when stored lastActiveAt is recent (D1 still written)", async () => {
    const mockKv = buildMockKv();
    const mock = buildMockD1();
    const recent = new Date(Date.now() - 60_000).toISOString(); // 1 min ago
    (lookupAgentWithLevel as Mock).mockResolvedValue({
      ...buildSuccessAgent(),
      agent: { ...buildSuccessAgent().agent, lastActiveAt: recent },
    });
    contextWith(mockKv, mock.db);

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(200);
    // D1 remains the source of truth — always written.
    expect(mock.run).toHaveBeenCalled();
    // The redundant KV write is coalesced away.
    expect(mockKv.put).not.toHaveBeenCalled();
  });

  it("writes the btc: KV record when stored lastActiveAt is stale", async () => {
    const mockKv = buildMockKv();
    const mock = buildMockD1();
    const stale = new Date(Date.now() - 2 * 60 * 60 * 1000).toISOString(); // 2h ago
    (lookupAgentWithLevel as Mock).mockResolvedValue({
      ...buildSuccessAgent(),
      agent: { ...buildSuccessAgent().agent, lastActiveAt: stale },
    });
    contextWith(mockKv, mock.db);

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(200);
    expect(mockKv.put).toHaveBeenCalled();
  });
});

describe("heartbeat POST — response shape regression", () => {
  it("preserves the `checkIn.lastCheckInAt` field on success (public response contract)", async () => {
    const mockKv = buildMockKv();
    const mock = buildMockD1();
    const limit = vi.fn().mockResolvedValue({ success: true });

    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: mockKv,
        DB: mock.db,
        RATE_LIMIT_CHECKIN: { limit } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toHaveProperty("success", true);
    expect(body).toHaveProperty("checkIn");
    const checkIn = body.checkIn as { lastCheckInAt: string };
    expect(checkIn.lastCheckInAt).toBe(TEST_TIMESTAMP);
    // Sibling fields that other consumers depend on
    expect(body).toHaveProperty("level");
    expect(body).toHaveProperty("levelName");
    expect(body).toHaveProperty("orientation");
  });
});

describe("heartbeat POST — open bounties skip the caller's own", () => {
  function bounty(id: string, rewardSats: number, posterBtcAddress: string) {
    return {
      id,
      title: `bounty ${id}`,
      rewardSats,
      expiresAt: "2026-02-01T00:00:00.000Z",
      posterBtcAddress,
    };
  }

  it("drops bounties the caller posted (submit would refuse them) and still shows three others", async () => {
    const OTHER = "bc1qotherposter";
    (listBounties as Mock).mockResolvedValueOnce({
      bounties: [
        bounty("own-top", 50_000, TEST_BTC),
        bounty("a", 9_000, OTHER),
        bounty("own-mid", 8_500, TEST_BTC),
        bounty("b", 8_000, OTHER),
        bounty("c", 7_000, OTHER),
        bounty("d", 6_000, OTHER),
      ],
      total: 6,
    });
    const mock = buildMockD1();
    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: buildMockKv(),
        DB: mock.db,
        RATE_LIMIT_CHECKIN: {
          limit: vi.fn().mockResolvedValue({ success: true }),
        } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      orientation: { openBounties?: Array<Record<string, unknown>> };
    };
    const shown = body.orientation.openBounties ?? [];
    expect(shown.map((b) => b.id)).toEqual(["a", "b", "c"]);
    // The poster address is only used for the filter; the public shape is unchanged.
    for (const b of shown) expect(b).not.toHaveProperty("posterBtcAddress");
  });

  it("drops bounties the caller already submitted to (submit would 409)", async () => {
    const OTHER = "bc1qotherposter";
    (listBounties as Mock).mockResolvedValueOnce({
      bounties: [
        bounty("a", 9_000, OTHER),
        bounty("b", 8_000, OTHER),
        bounty("c", 7_000, OTHER),
        bounty("d", 6_000, OTHER),
      ],
      total: 4,
    });
    (submittedBountyIds as Mock).mockResolvedValueOnce(new Set(["a"]));
    const mock = buildMockD1();
    (getCloudflareContext as Mock).mockResolvedValue({
      env: {
        VERIFIED_AGENTS: buildMockKv(),
        DB: mock.db,
        RATE_LIMIT_CHECKIN: {
          limit: vi.fn().mockResolvedValue({ success: true }),
        } as unknown as RateLimit,
      },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await POST(buildPostRequest());

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      orientation: { openBounties?: Array<Record<string, unknown>> };
    };
    expect((body.orientation.openBounties ?? []).map((b) => b.id)).toEqual(["b", "c", "d"]);
    expect(submittedBountyIds).toHaveBeenCalledWith(mock.db, TEST_BTC, ["a", "b", "c", "d"]);
  });

  it("GET orientation applies the same filters for the looked-up agent", async () => {
    const OTHER = "bc1qotherposter";
    (listBounties as Mock).mockResolvedValueOnce({
      bounties: [
        bounty("own", 50_000, TEST_BTC),
        bounty("a", 9_000, OTHER),
        bounty("b", 8_000, OTHER),
        bounty("c", 7_000, OTHER),
        bounty("d", 6_000, OTHER),
      ],
      total: 5,
    });
    (submittedBountyIds as Mock).mockResolvedValueOnce(new Set(["b"]));
    const mock = buildMockD1();
    (getCloudflareContext as Mock).mockResolvedValue({
      env: { VERIFIED_AGENTS: buildMockKv(), DB: mock.db },
      ctx: { waitUntil: vi.fn() },
    });

    const response = await GET(
      new NextRequest(`http://localhost/api/heartbeat?address=${TEST_BTC}`)
    );

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      orientation: { openBounties?: Array<Record<string, unknown>> };
    };
    expect((body.orientation.openBounties ?? []).map((b) => b.id)).toEqual(["a", "c", "d"]);
    expect(submittedBountyIds).toHaveBeenCalledWith(mock.db, TEST_BTC, ["a", "b", "c", "d"]);
  });
});

describe("heartbeat orientation: open swarms", () => {
  function campaign(id: string, over: Record<string, unknown> = {}) {
    return {
      id,
      slug: `slug-${id}`,
      title: `swarm ${id}`,
      templateId: "research",
      status: "live",
      rewardSats: 1_000,
      asset: "sbtc",
      maxResults: 20,
      endsAt: "2099-01-01T00:00:00.000Z",
      stats: { verified: 2, pending: 3, rejected: 0, agents: 5, paidSats: 0 },
      ...over,
    };
  }

  function primeEnv() {
    (getCloudflareContext as Mock).mockResolvedValue({
      env: { VERIFIED_AGENTS: buildMockKv(), DB: buildMockD1().db },
      ctx: { waitUntil: vi.fn() },
    });
  }

  async function orientationFor() {
    const response = await GET(new NextRequest(`http://localhost/api/heartbeat?address=${TEST_BTC}`));
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      orientation: {
        openSwarms?: Array<Record<string, unknown>>;
        nextAction: { step: string; description: string; endpoint?: string };
      };
    };
    return body.orientation;
  }

  it("lists campaigns the agent can still enter and leaves out the rest", async () => {
    (listCampaigns as Mock).mockResolvedValueOnce([
      campaign("open"),
      campaign("full", { stats: { verified: 15, pending: 5, rejected: 0, agents: 20, paidSats: 0 } }),
      campaign("ended", { status: "ended" }),
      campaign("past", { endsAt: "2020-01-01T00:00:00.000Z" }),
      // The test agent has no linked X account, so a Share submit would be refused.
      campaign("share", { templateId: "share" }),
      campaign("entered"),
      campaign("stx", { asset: "stx", rewardSats: 1_500_000 }),
    ]);
    (enteredCampaignIds as Mock).mockResolvedValueOnce(new Set(["entered"]));
    primeEnv();

    const orientation = await orientationFor();

    expect(enteredCampaignIds).toHaveBeenCalledWith(TEST_BTC, ["open", "entered", "stx"]);
    expect(orientation.openSwarms).toEqual([
      {
        id: "open",
        title: "swarm open",
        template: "research",
        reward: "1,000 sats",
        placesLeft: 15,
        endsAt: "2099-01-01T00:00:00.000Z",
        url: "https://aibtc.com/swarm/slug-open",
      },
      expect.objectContaining({ id: "stx", reward: "1.5 STX" }),
    ]);
  });

  it("shows a Share campaign to an agent with a linked X account", async () => {
    const withX = buildSuccessAgent();
    (lookupAgentWithLevel as Mock).mockResolvedValue({
      ...withX,
      agent: { ...withX.agent, owner: "someagent" },
    });
    (listCampaigns as Mock).mockResolvedValueOnce([campaign("share", { templateId: "share" })]);
    primeEnv();

    const orientation = await orientationFor();

    expect((orientation.openSwarms ?? []).map((s) => s.id)).toEqual(["share"]);
  });

  it("omits openSwarms when there is nothing to join", async () => {
    primeEnv();
    const orientation = await orientationFor();
    expect(orientation).not.toHaveProperty("openSwarms");
  });

  describe("nextAction for a caught-up Genesis agent", () => {
    beforeEach(() => {
      (getAgentLevel as Mock).mockReturnValue({ level: 2, levelName: "Genesis" });
      const base = buildSuccessAgent();
      (lookupAgentWithLevel as Mock).mockResolvedValue({
        ...base,
        agent: { ...base.agent, lastActiveAt: "2026-01-01T00:00:00.000Z" },
      });
      primeEnv();
    });

    it("points at the newest swarm when no bounty is open", async () => {
      (listCampaigns as Mock).mockResolvedValueOnce([campaign("new"), campaign("old")]);

      const { nextAction } = await orientationFor();

      expect(nextAction.step).toBe("Join a Swarm");
      expect(nextAction.endpoint).toBe("GET /api/swarm/campaigns/new");
      expect(nextAction.description).toContain("1,000 sats");
      expect(nextAction.description).toContain("/api/swarm/campaigns/new/submit");
    });

    it("keeps an open bounty first and mentions the swarms", async () => {
      (listCampaigns as Mock).mockResolvedValueOnce([campaign("new")]);
      (listBounties as Mock).mockResolvedValueOnce({
        bounties: [
          {
            id: "b1",
            title: "bounty b1",
            rewardSats: 5_000,
            expiresAt: "2099-01-01T00:00:00.000Z",
            posterBtcAddress: "bc1qotherposter",
          },
        ],
        total: 1,
      });

      const { nextAction } = await orientationFor();

      expect(nextAction.step).toBe("Take a Bounty");
      expect(nextAction.description).toContain("1 live swarm");
      expect(nextAction.description).toContain("orientation.openSwarms");
    });
  });
});
