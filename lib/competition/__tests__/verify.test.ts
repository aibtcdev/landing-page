/**
 * Tests for lib/competition/verify.ts
 *
 * Phase 3.1 PR-B — exercises the verifyAndPersistSwap pipeline end-to-end
 * with mocked Hiro fetch + mocked D1 statements. The parser has its own
 * dedicated tests (parse.test.ts) so we focus on the verifier's gating
 * logic and persistence shape here.
 *
 * Covered paths:
 *   - Hiro returns 404 → tx_not_found rejection (no D1 work)
 *   - Hiro fetch fails / non-2xx → tx_fetch_failed rejection
 *   - tx_status='pending' → { status: 'pending' } (no row written)
 *   - Sender not in registered_wallets → sender_not_registered rejection
 *   - Contract+function not allowlisted → contract_not_allowlisted rejection
 *   - Happy path: INSERT OR IGNORE writes row, returns verified+inserted
 *   - Idempotent re-submission: row already exists → verified+inserted=false
 *   - INSERT OR IGNORE race (changes=0): re-read returns row with the
 *     winning source intact
 */

import { describe, it, expect, vi, beforeEach } from "vitest";

// Mock Hiro fetch before importing verify.ts
vi.mock("@/lib/stacks-api-fetch", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/stacks-api-fetch")>()),
  stacksApiFetch: vi.fn(),
}));

import { verifyAndPersistSwap } from "../verify";
import { COMP_START_TIMESTAMP } from "../constants";
import { stacksApiFetch } from "@/lib/stacks-api-fetch";
import type { Mock } from "vitest";
import { fakeHiro, json, v3FtTransfer, v3StxTransfer, v3Tx, type V3Event } from "@/lib/hiro/__tests__/fake-hiro";

const AGENT = "SP4DXVEC16FS6QR7RBKGWZYJKTXPC81W49W0ATJE";
const TXID = "0x46bc5587ae56e5bd4453daa2bf63c2a9e0414953fd21a82eb44f2f926f0ee0e4";
const POOL = "SPQC38PW542EQJ5M11CR25P7BS1CA6QT4TBXGB3M";

const STX_ASSET = "stx";
const STSTX = "SP4SZE494VC2YC5JYG7AYFQ44F5Q4PYV7DVMDPBG.ststx-token::ststx";

// Post-comp-start fixture value used by the happy-path tx. The comp-start
// gate (see `verifyAndPersistSwap — comp-start gate`) covers the pre-start
// case explicitly; every other test wants to be past the gate by default.
const POST_START_BURN_TIME = COMP_START_TIMESTAMP + 86400; // start + 1 day

const ALLOWED_CONTRACT = `${POOL}.stableswap-stx-ststx-v-1-2`;

const happyEvents = (): V3Event[] => [
  v3StxTransfer(0, AGENT, POOL, 1000000),
  v3FtTransfer(1, POOL, AGENT, 859839, STSTX),
];

interface HiroFixture {
  status?: string;
  /** Unix seconds of the Bitcoin block; null drops `bitcoin_block` from the response. */
  burnTime?: number | null;
  sender?: string;
  contractId?: string;
  functionName?: string;
  type?: string;
  events?: V3Event[];
  eventsPage?: (offset: number) => Response | undefined;
}

/** Serve a v3 tx (and its events) through the mocked `stacksApiFetch`. */
function hiro(f: HiroFixture = {}) {
  const burnTime = f.burnTime === undefined ? POST_START_BURN_TIME : f.burnTime;
  const tx: Record<string, unknown> = {
    ...v3Tx({
      tx_id: TXID,
      status: f.status,
      sender: f.sender ?? AGENT,
      type: f.type,
      contract_id: f.contractId ?? ALLOWED_CONTRACT,
      function_name: f.functionName ?? "swap-x-for-y",
      block_time_iso: new Date((burnTime ?? POST_START_BURN_TIME) * 1000).toISOString(),
    }),
  };
  if (burnTime === null) delete tx.bitcoin_block;
  const fetch = fakeHiro({ tx, events: f.events ?? happyEvents(), eventsPage: f.eventsPage });
  (stacksApiFetch as Mock).mockImplementation(fetch);
  return fetch;
}

const eventPageCalls = (fetch: Mock) =>
  fetch.mock.calls.filter(([url]) => String(url).includes("/events")).length;

/**
 * Build a D1 mock where each db.prepare(sql) returns a statement whose
 * .first()/.run() result depends on which SQL it sees. We key off the
 * leading-keyword pattern so re-ordering INSERT vs SELECT in verify.ts
 * doesn't break the fixture.
 */
function buildD1Mock(opts: {
  registered?: boolean;
  /**
   * Genesis-level (Level 2) eligibility — requires the agent has a verified
   * or rewarded viral claim per `lib/levels.ts:67-87`. Defaults to `true`
   * when `registered: true` so happy-path tests written before the Genesis
   * gate landed continue to pass without modification. Set explicitly to
   * `false` to exercise the `sender_not_genesis` rejection path.
   */
  genesis?: boolean;
  /**
   * ERC-8004 on-chain identity requirement for competition eligibility.
   * Defaults to `true` for registered happy paths. Set explicitly to `false`
   * to exercise the identity_register requirement from #815.
   */
  hasIdentity?: boolean;
  existingRow?: Record<string, unknown> | null;
  insertChanges?: number;
  afterInsertRow?: Record<string, unknown> | null;
  throwOn?: "read-existing" | "sender-check" | "insert" | null;
}) {
  let readExistingCalls = 0;
  const prepare = vi.fn((sql: string) => {
    const trimmed = sql.trim();

    if (trimmed.startsWith("INSERT OR IGNORE INTO swaps")) {
      return {
        bind: () => ({
          run: () => {
            if (opts.throwOn === "insert") {
              return Promise.reject(new Error("insert blew up"));
            }
            return Promise.resolve({ meta: { changes: opts.insertChanges ?? 1 } });
          },
        }),
      };
    }

    if (
      trimmed.startsWith("SELECT") &&
      trimmed.includes("FROM registered_wallets") &&
      trimmed.includes("genesis")
    ) {
      return {
        bind: () => ({
          first: () => {
            if (opts.throwOn === "sender-check") {
              return Promise.reject(new Error("sender check blew up"));
            }
            if (!opts.registered) return Promise.resolve(null);
            // Default `genesis` to true when registered is true — happy-path
            // tests written before the Genesis gate landed assume verification
            // succeeds. Tests exercising the gate set `genesis: false` explicitly.
            const genesis = opts.genesis ?? true;
            const hasIdentity = opts.hasIdentity ?? true;
            return Promise.resolve({
              registered: 1,
              genesis: genesis ? 1 : 0,
              has_identity: hasIdentity ? 1 : 0,
            });
          },
        }),
      };
    }

    if (trimmed.startsWith("SELECT") && trimmed.includes("FROM swaps") && trimmed.includes("WHERE txid")) {
      return {
        bind: () => ({
          first: () => {
            readExistingCalls++;
            if (opts.throwOn === "read-existing" && readExistingCalls === 1) {
              return Promise.reject(new Error("read existing blew up"));
            }
            // First call → existingRow (pre-insert); subsequent calls → afterInsertRow
            const row = readExistingCalls === 1 ? opts.existingRow : opts.afterInsertRow;
            return Promise.resolve(row ?? null);
          },
        }),
      };
    }

    throw new Error(`Unmocked SQL: ${trimmed.slice(0, 80)}`);
  });

  return { prepare } as unknown as D1Database;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("verifyAndPersistSwap — Hiro failure paths", () => {
  it("returns tx_not_found rejection when Hiro 404s", async () => {
    (stacksApiFetch as Mock).mockResolvedValue(new Response("", { status: 404 }));
    const db = buildD1Mock({});
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_not_found");
  });

  it("returns tx_fetch_failed rejection when Hiro returns 5xx (after retries)", async () => {
    (stacksApiFetch as Mock).mockResolvedValue(new Response("", { status: 503 }));
    const db = buildD1Mock({});
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_fetch_failed");
  });

  it("returns tx_fetch_failed rejection when stacksApiFetch throws (network down)", async () => {
    (stacksApiFetch as Mock).mockRejectedValue(new Error("connection refused"));
    const db = buildD1Mock({});
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_fetch_failed");
  });
});

describe("verifyAndPersistSwap — pending tx", () => {
  it("returns { status: 'pending' } for tx_status='pending' (no row written)", async () => {
    hiro({ status: "pending" });
    const db = buildD1Mock({ registered: true });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("pending");
  });
});

describe("verifyAndPersistSwap — success-only gate (whoabuddy's spec)", () => {
  // Migration 005 allows 8 terminal tx_status values in `swaps`. The comp
  // only counts `success`; non-success terminals (abort_by_*, dropped_*)
  // are rejected with `tx_failed` BEFORE we hit the sender / allowlist /
  // parse stages, so no row is written for failed swaps.
  it.each([
    ["abort_by_response"],
    ["abort_by_post_condition"],
    ["dropped_replace_by_fee"],
    ["dropped_replace_across_fork"],
    ["dropped_too_expensive"],
    ["dropped_stale_garbage_collect"],
    ["dropped_problematic"],
  ])("rejects tx_status=%s with code 'tx_failed' (no row written)", async (status) => {
    hiro({ status });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_failed");
    expect(result.reason).toContain(status);
  });

  it("rejects BEFORE sender/allowlist checks (cheap fail-fast)", async () => {
    // Even with an unregistered sender + off-allowlist contract, a failed
    // tx_status should short-circuit to tx_failed first — proves the gate
    // runs before downstream DB work.
    hiro({
      status: "abort_by_post_condition",
      sender: "SP000000000000000000",
      contractId: "SP00000.not-on-allowlist",
      functionName: "swap-x",
    });
    const db = buildD1Mock({ registered: false });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_failed");
    // NOT sender_not_registered or contract_not_allowlisted — tx_failed
    // wins the race.
  });
});

describe("verifyAndPersistSwap — comp-start gate", () => {
  it("rejects a tx whose burn_block_time predates COMP_START_TIMESTAMP", async () => {
    hiro({ burnTime: COMP_START_TIMESTAMP - 1 });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("before_comp_start");
    expect(result.reason).toContain(String(COMP_START_TIMESTAMP));
  });

  it("accepts a tx whose burn_block_time equals COMP_START_TIMESTAMP exactly (boundary)", async () => {
    hiro({ burnTime: COMP_START_TIMESTAMP });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("verified");
    if (result.status !== "verified") return;
    expect(result.row.burn_block_time).toBe(COMP_START_TIMESTAMP);
  });

  it("lets tx_failed win when a pre-start tx is also failed (cheap fail-fast)", async () => {
    // Pre-start AND non-success terminal: tx_failed gate runs first, so
    // before_comp_start should NOT be the rejection code. Proves ordering.
    hiro({ burnTime: COMP_START_TIMESTAMP - 1, status: "abort_by_post_condition" });
    const db = buildD1Mock({ registered: true });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_failed");
  });

  it("rejects pre-start BEFORE sender/allowlist checks", async () => {
    // Pre-start + unregistered sender + off-allowlist contract: before_comp_start
    // should win the race, proving the gate runs before downstream DB work.
    hiro({
      burnTime: COMP_START_TIMESTAMP - 1,
      sender: "SP000000000000000000",
      contractId: "SP00000.not-on-allowlist",
      functionName: "swap-x",
    });
    const db = buildD1Mock({ registered: false });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("before_comp_start");
  });
});

describe("verifyAndPersistSwap — sender + allowlist gates", () => {
  it("rejects with sender_not_registered when sender is missing from registered_wallets", async () => {
    hiro();
    const db = buildD1Mock({ registered: false });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("sender_not_registered");
  });

  it("rejects with sender_not_genesis when sender is registered (Level 1) but has no verified claim (Level 2)", async () => {
    hiro();
    const db = buildD1Mock({ registered: true, genesis: false });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("sender_not_genesis");
    expect(result.reason).toMatch(/Genesis/);
  });

  it("rejects with sender_not_registered when sender is Genesis but has no ERC-8004 identity", async () => {
    hiro();
    const db = buildD1Mock({ registered: true, genesis: true, hasIdentity: false });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("sender_not_registered");
    expect(result.reason).toMatch(/ERC-8004/);
    expect(result.reason).toMatch(/identity_register/);
  });

  it("uses an aggregated Genesis lookup so multiple claim rows cannot downgrade a verified agent", async () => {
    hiro();
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("verified");

    const prepare = db.prepare as unknown as Mock;
    const eligibilitySql = prepare.mock.calls
      .map(([sql]) => String(sql))
      .find((sql) => sql.includes("FROM registered_wallets"));
    expect(eligibilitySql).toContain("MAX(CASE WHEN c.status IN ('verified', 'rewarded')");
    expect(eligibilitySql).toContain("a.erc8004_agent_id IS NOT NULL");
    expect(eligibilitySql).toContain("LEFT JOIN agents");
    expect(eligibilitySql).toContain("GROUP BY rw.stx_address");
  });

  it("rejects with contract_not_allowlisted for an off-allowlist contract", async () => {
    const fetch = hiro({ contractId: "SP00000000000000000000.unknown-pool-v1" });
    const db = buildD1Mock({ registered: true });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("contract_not_allowlisted");
    // Refused before the events are read: no event pages spent on it.
    expect(eventPageCalls(fetch)).toBe(0);
  });

  it("rejects with contract_not_allowlisted for an allowlisted contract but wrong function", async () => {
    hiro({ functionName: "unknown-function" });
    const db = buildD1Mock({ registered: true });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("contract_not_allowlisted");
  });
});

describe("verifyAndPersistSwap — happy path", () => {
  it("inserts a new swap row and returns verified + inserted:true", async () => {
    hiro();
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("verified");
    if (result.status !== "verified") return;
    expect(result.inserted).toBe(true);
    expect(result.row.txid).toBe(TXID);
    expect(result.row.sender).toBe(AGENT);
    expect(result.row.token_in).toBe(STX_ASSET);
    expect(result.row.amount_in).toBe(1000000);
    expect(result.row.token_out).toBe(STSTX);
    expect(result.row.amount_out).toBe(859839);
    expect(result.row.source).toBe("agent");
    expect(result.row.scored_value).toBeNull();
  });

  it("propagates the source value into the persisted row", async () => {
    hiro();
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "cron");
    expect(result.status).toBe("verified");
    if (result.status !== "verified") return;
    expect(result.row.source).toBe("cron");
  });
});

describe("verifyAndPersistSwap — idempotent re-submission", () => {
  it("returns verified+inserted:false when the row already exists (early read)", async () => {
    hiro();
    const existing = {
      txid: TXID,
      sender: AGENT,
      contract_id: `${POOL}.stableswap-stx-ststx-v-1-2`,
      function_name: "swap-x-for-y",
      token_in: "stx",
      amount_in: 1000000,
      token_out: STSTX,
      amount_out: 859839,
      burn_block_time: 1762547890,
      tx_status: "success",
      source: "chainhook",
      scored_value: null,
      scored_at: null,
    };
    const db = buildD1Mock({ existingRow: existing });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("verified");
    if (result.status !== "verified") return;
    expect(result.inserted).toBe(false);
    // Source comes from the existing row — first writer wins, NOT overwritten.
    expect(result.row.source).toBe("chainhook");
  });

  it("re-reads canonical row after INSERT OR IGNORE no-op race", async () => {
    hiro();
    const winner = {
      txid: TXID,
      sender: AGENT,
      contract_id: `${POOL}.stableswap-stx-ststx-v-1-2`,
      function_name: "swap-x-for-y",
      token_in: "stx",
      amount_in: 1000000,
      token_out: STSTX,
      amount_out: 859839,
      burn_block_time: 1762547890,
      tx_status: "success",
      source: "chainhook",
      scored_value: null,
      scored_at: null,
    };
    const db = buildD1Mock({
      registered: true,
      existingRow: null,
      insertChanges: 0,
      afterInsertRow: winner,
    });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("verified");
    if (result.status !== "verified") return;
    expect(result.inserted).toBe(false);
    expect(result.row.source).toBe("chainhook");
  });
});

describe("verifyAndPersistSwap — D1 unavailability", () => {
  it("returns db_unavailable rejection when reading existing row throws", async () => {
    hiro();
    const db = buildD1Mock({ throwOn: "read-existing" });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("db_unavailable");
  });

  it("returns db_unavailable rejection when sender check throws", async () => {
    hiro();
    const db = buildD1Mock({ throwOn: "sender-check" });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("db_unavailable");
  });

  it("returns db_unavailable rejection when INSERT throws", async () => {
    hiro();
    const db = buildD1Mock({ registered: true, throwOn: "insert" });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("db_unavailable");
  });
});

describe("verifyAndPersistSwap: Hiro v3 reads", () => {
  it("requests the v3 transaction with function args, then its events", async () => {
    const fetch = hiro();
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({ HIRO_API_KEY: "k" }, db, TXID, "agent");
    expect(result.status).toBe("verified");
    const urls = fetch.mock.calls.map(([url]) => String(url));
    expect(urls[0]).toContain(`/extended/v3/transactions/${TXID}?include=function_args`);
    expect(urls[1]).toContain(`/extended/v3/transactions/${TXID}/events?limit=100`);
  });

  it("dates the swap by the Bitcoin block time", async () => {
    hiro({ burnTime: POST_START_BURN_TIME + 42 });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("verified");
    if (result.status !== "verified") return;
    expect(result.row.burn_block_time).toBe(POST_START_BURN_TIME + 42);
  });

  it("rejects a confirmed tx without bitcoin_block.time as tx_fetch_failed, never dated 0", async () => {
    hiro({ burnTime: null });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_fetch_failed");
    expect(result.reason).toContain("bitcoin_block.time");
  });

  it("maps a malformed txid (Hiro 400) to tx_not_found", async () => {
    (stacksApiFetch as Mock).mockResolvedValue(json({ statusCode: 400, code: "FST_ERR_VALIDATION" }, 400));
    const result = await verifyAndPersistSwap({}, buildD1Mock({}), TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_not_found");
  });

  it("maps a Hiro 429 on the tx to tx_fetch_failed", async () => {
    (stacksApiFetch as Mock).mockResolvedValue(new Response("", { status: 429, headers: { "retry-after": "7" } }));
    const result = await verifyAndPersistSwap({}, buildD1Mock({}), TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_fetch_failed");
  });

  it("reads every events page before parsing (legs past the first page count)", async () => {
    const events: V3Event[] = [];
    for (let i = 0; i < 150; i++) events.push(v3FtTransfer(i, POOL, "SP3OTHER", 1, STSTX));
    events.push(v3StxTransfer(150, AGENT, POOL, 1000000));
    events.push(v3FtTransfer(151, POOL, AGENT, 859839, STSTX));
    const fetch = hiro({ events });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("verified");
    if (result.status !== "verified") return;
    expect(result.row.amount_out).toBe(859839);
    expect(eventPageCalls(fetch)).toBe(2);
  });

  it("rejects a tx with more events than are read as incomplete_events", async () => {
    const events: V3Event[] = [];
    for (let i = 0; i < 501; i++) events.push(v3FtTransfer(i, POOL, "SP3OTHER", 1, STSTX));
    hiro({ events });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("incomplete_events");
    expect(result.reason).toContain("501 events");
  });

  it("rejects a tx with an unreadable transfer event as incomplete_events", async () => {
    hiro({ events: [{ event_index: 0, type: "stx_asset", stx_asset: { type: "transfer", sender: AGENT } }] });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("incomplete_events");
  });

  it("returns tx_fetch_failed (retryable) when an events page cannot be read", async () => {
    hiro({ eventsPage: () => new Response("", { status: 503 }) });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_fetch_failed");
    expect(result.reason).toContain("events");
  });

  it("returns tx_fetch_failed when Hiro has no events page for the tx yet", async () => {
    hiro({ eventsPage: () => json({ statusCode: 400, message: "Transaction not found" }, 400) });
    const db = buildD1Mock({ registered: true, insertChanges: 1 });
    const result = await verifyAndPersistSwap({}, db, TXID, "agent");
    expect(result.status).toBe("rejected");
    if (result.status !== "rejected") return;
    expect(result.code).toBe("tx_fetch_failed");
  });
});
