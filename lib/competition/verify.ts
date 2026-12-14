/**
 * Single-tx verifier for the trading-comp surface.
 *
 * `verifyAndPersistSwap` is the shared entry point used by the ingestion
 * paths (agent-submit POST and SchedulerDO catch-up). It takes a
 * txid, fetches the tx from Hiro's v3 API (through `lib/hiro/`), runs sender +
 * allowlist checks, reads the tx events, parses the swap, and persists via
 * INSERT OR IGNORE (first writer wins on `(txid)`).
 *
 * Phase 3.1 PR-B — agent-submit POST is the first caller. SchedulerDO reuses
 * the same function with a different `source`.
 *
 * Return shape is a discriminated result so callers can map it to:
 *   - 200 with the persisted row (verified / idempotent re-submission)
 *   - 202 with { accepted: true } when the tx is still pending.
 *   - 4xx structured rejection (sender_not_registered, contract_not_allowlisted,
 *     tx_failed, malformed)
 *
 * The handoff hard constraint: NO row is ever written to `swaps` for a
 * pending/in-flight tx. Migration 005 forbids it.
 */

import type { Logger } from "@/lib/logging";
import { fetchStacksTx, keyedHiroClient, type HiroClient, type HiroFailure, type StacksTx } from "@/lib/hiro/transactions";
import { loadTxEvents, TX_EVENT_MAX, type TxEvent } from "@/lib/hiro/tx-events";
import { isAllowedSwap } from "./allowlist";
import { COMP_START_TIMESTAMP } from "./constants";
import { parseSwapFromTx } from "./parse";
import type { SwapRow } from "./d1-reads";
import { recordSwapInsert } from "./stats";

/** The Stacks tx_status values that mean "still in flight; no row should be written". */
const PENDING_STATUSES = new Set<string>(["pending"]);

/** Terminal tx_status values accepted by the swaps table CHECK constraint. */
const TERMINAL_STATUSES = new Set<string>([
  "success",
  "abort_by_response",
  "abort_by_post_condition",
  "dropped_replace_by_fee",
  "dropped_replace_across_fork",
  "dropped_too_expensive",
  "dropped_stale_garbage_collect",
  "dropped_problematic",
]);

export type VerifyFailureCode =
  | "sender_not_registered"
  | "sender_not_genesis"
  | "contract_not_allowlisted"
  | "tx_not_found"
  | "tx_fetch_failed"
  | "tx_failed"
  | "before_comp_start"
  | "malformed_tx"
  | "invalid_amount"
  | "incomplete_events"
  | "db_unavailable";

export type VerifyResult =
  | { status: "verified"; inserted: boolean; row: SwapRow }
  | { status: "pending" }
  | { status: "rejected"; code: VerifyFailureCode; reason: string };

export interface VerifyEnv {
  HIRO_API_KEY?: string;
}

interface PersistArgs {
  txid: string;
  sender: string;
  contract_id: string;
  function_name: string;
  token_in: string;
  amount_in: number;
  token_out: string;
  amount_out: number;
  burn_block_time: number;
  tx_status: string;
  source: SwapRow["source"];
  raw_event_json: string;
}

/**
 * Look up a sender's eligibility tier.
 *
 *   "not_registered" → no row in `registered_wallets`
 *   "registered"     → in `registered_wallets` but no verified/rewarded claim
 *                       (Level 1 — Verified Agent in `lib/levels.ts`)
 *   "genesis"        → in `registered_wallets` AND has a verified/rewarded
 *                       viral claim (Level 2 — Genesis), but no ERC-8004
 *                       on-chain identity yet
 *   "eligible"       → Genesis AND has an ERC-8004 identity
 *
 * Genesis predicate matches `computeLevel()` in `lib/levels.ts:67-87`.
 * The competition adds one more gate from #815: an ERC-8004 identity
 * (`agents.erc8004_agent_id IS NOT NULL`). The JOIN path is:
 *
 *   registered_wallets.stx_address
 *     → agents.stx_address (UNIQUE)
 *     → claims.btc_address (= agents.btc_address)
 *
 * Single round-trip with aggregation — campaign verifier needs to know
 * "registered?", "Genesis?", and "identity minted?" to produce the right
 * rejection code. Claims are not assumed unique per BTC address, so the
 * query collapses any number of claim rows into one tier decision.
 */
type SenderTier = "not_registered" | "registered" | "genesis" | "eligible";

async function senderEligibilityTier(
  db: D1Database,
  stxAddress: string
): Promise<SenderTier> {
  const row = await db
    .prepare(
      `
      SELECT
        1 AS registered,
        MAX(CASE WHEN c.status IN ('verified', 'rewarded') THEN 1 ELSE 0 END) AS genesis,
        MAX(CASE WHEN a.erc8004_agent_id IS NOT NULL THEN 1 ELSE 0 END) AS has_identity
      FROM registered_wallets rw
      LEFT JOIN agents a ON a.stx_address = rw.stx_address
      LEFT JOIN claims c ON c.btc_address = a.btc_address
      WHERE rw.stx_address = ?1
      GROUP BY rw.stx_address
      `
    )
    .bind(stxAddress)
    .first<{ registered: number; genesis: number; has_identity: number }>();
  if (!row) return "not_registered";
  if (row.genesis !== 1) return "registered";
  return row.has_identity === 1 ? "eligible" : "genesis";
}

async function insertSwap(
  db: D1Database,
  args: PersistArgs
): Promise<{ inserted: boolean }> {
  const sql = `
    INSERT OR IGNORE INTO swaps (
      txid, sender, contract_id, function_name,
      token_in, amount_in, token_out, amount_out,
      burn_block_time, tx_status, source, raw_event_json
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;
  const meta = await db
    .prepare(sql)
    .bind(
      args.txid,
      args.sender,
      args.contract_id,
      args.function_name,
      args.token_in,
      args.amount_in,
      args.token_out,
      args.amount_out,
      args.burn_block_time,
      args.tx_status,
      args.source,
      args.raw_event_json
    )
    .run();
  return { inserted: (meta.meta?.changes ?? 0) > 0 };
}

async function readSwap(
  db: D1Database,
  txid: string
): Promise<SwapRow | null> {
  const sql = `
    SELECT
      txid, sender, contract_id, function_name,
      token_in, amount_in, token_out, amount_out,
      burn_block_time, tx_status, source, scored_value, scored_at
    FROM swaps
    WHERE txid = ?1
  `;
  const row = await db.prepare(sql).bind(txid).first<{
    txid: string;
    sender: string;
    contract_id: string;
    function_name: string;
    token_in: string;
    amount_in: number;
    token_out: string;
    amount_out: number;
    burn_block_time: number;
    tx_status: string;
    source: string;
    scored_value: number | null;
    scored_at: string | null;
  }>();
  if (!row) return null;
  return {
    ...row,
    source: row.source as SwapRow["source"],
  };
}

type FetchFailure = { ok: false; code: "tx_not_found" | "tx_fetch_failed"; reason: string };

/** Map a Hiro failure: a txid Hiro does not know (or refuses) is not found; anything else is retryable. */
function fetchFailure(failure: HiroFailure, txid: string, what: string): FetchFailure {
  switch (failure.kind) {
    case "not_found":
      return { ok: false, code: "tx_not_found", reason: `Hiro returned 404 for ${txid}` };
    case "rejected":
      return { ok: false, code: "tx_not_found", reason: `Hiro refused txid ${txid} (HTTP ${failure.status})` };
    case "rate_limited":
      return { ok: false, code: "tx_fetch_failed", reason: `Hiro rate-limited the ${what} read (retry after ${failure.retryAfterSeconds}s)` };
    case "unavailable":
      return { ok: false, code: "tx_fetch_failed", reason: `Hiro ${what} read failed: ${failure.detail}` };
  }
}

function hiroClientFor(env: VerifyEnv, logger?: Logger): HiroClient {
  return keyedHiroClient(env.HIRO_API_KEY, { logger });
}

/**
 * Fetch a tx by id from Hiro. Returns a tagged result so the verifier can
 * distinguish "Hiro is down" (retryable) from "tx genuinely not found".
 */
export async function fetchTxFromHiro(
  client: HiroClient,
  txid: string
): Promise<{ ok: true; tx: StacksTx } | FetchFailure> {
  const read = await fetchStacksTx(client, txid);
  return read.ok ? { ok: true, tx: read.value } : fetchFailure(read.failure, txid, "transaction");
}

/**
 * Read every event of a confirmed tx. A swap is parsed from the agent's legs,
 * so a partial list could pick the wrong legs: anything short of the whole
 * list is a rejection, never a parse.
 */
async function fetchAllEvents(
  client: HiroClient,
  tx: StacksTx
): Promise<
  | { ok: true; events: TxEvent[] }
  | FetchFailure
  | { ok: false; code: "incomplete_events"; reason: string }
> {
  const load = await loadTxEvents({ first: client, rest: client }, tx, () => false);
  switch (load.state) {
    case "complete":
    case "found":
      return { ok: true, events: load.events };
    case "truncated":
      return {
        ok: false,
        code: "incomplete_events",
        reason: `Transaction has ${tx.eventCount} events; only the first ${TX_EVENT_MAX} are read, so the swap legs cannot be determined.`,
      };
    case "incomplete":
      return { ok: false, code: "incomplete_events", reason: `Transaction events could not be read in full: ${load.detail}` };
    case "unreachable":
      return fetchFailure(load.failure, tx.txid, "events");
  }
}

/**
 * Verify a single txid and persist it to D1 if it represents an allowlisted
 * swap by a registered sender. See module docstring for the contract.
 */
export async function verifyAndPersistSwap(
  env: VerifyEnv,
  db: D1Database,
  txid: string,
  source: SwapRow["source"],
  logger?: Logger
): Promise<VerifyResult> {
  // D1 readSwap runs FIRST — if the row already exists (idempotent
  // re-submission OR another ingestion path wrote it), short-circuit
  // before the Hiro fetch. Saves the wasted upstream call on every
  // duplicate submit and lets the route layer return 409 Conflict
  // promptly. The route is responsible for translating
  // { inserted: false } into a 409 with the existing_row payload.
  let existing: SwapRow | null = null;
  try {
    existing = await readSwap(db, txid);
  } catch (err) {
    logger?.warn?.("competition.verify.read_existing_failed", {
      error: String(err),
      txid,
    });
    return {
      status: "rejected",
      code: "db_unavailable",
      reason: `D1 read failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (existing) {
    return { status: "verified", inserted: false, row: existing };
  }

  const client = hiroClientFor(env, logger);
  const fetchRes = await fetchTxFromHiro(client, txid);
  if (!fetchRes.ok) {
    return { status: "rejected", code: fetchRes.code, reason: fetchRes.reason };
  }
  const tx = fetchRes.tx;

  if (PENDING_STATUSES.has(tx.status)) {
    return { status: "pending" };
  }
  if (!TERMINAL_STATUSES.has(tx.status)) {
    return {
      status: "rejected",
      code: "malformed_tx",
      reason: `Unknown tx_status '${tx.status}'`,
    };
  }

  // Success-only gate per the comp spec (whoabuddy's reframing on the
  // attribution gist: "assert tx_status == success"). Non-success terminal
  // statuses — abort_by_response, abort_by_post_condition, dropped_* — are
  // schema-allowed in `swaps` for future-proofing but do NOT count toward
  // the competition. Reject before doing any further work (parse, FK check,
  // DB write); the schema's 8-status CHECK constraint stays so we can opt
  // in to recording failed attempts later without a migration.
  if (tx.status !== "success") {
    return {
      status: "rejected",
      code: "tx_failed",
      reason: `Transaction reached terminal status '${tx.status}' (not success). Failed swaps do not count toward the competition.`,
    };
  }

  // Swaps are dated by the Bitcoin (burn) block time. Hiro sends it for every
  // confirmed tx; without it the comp-start gate and scoring window cannot be
  // applied, so the tx is retried later rather than dated 0.
  const txBurnTime = tx.burnBlockTime;
  if (txBurnTime === null) {
    return {
      status: "rejected",
      code: "tx_fetch_failed",
      reason: "Hiro's transaction response has no bitcoin_block.time",
    };
  }

  // Comp-start gate. Trades whose burn_block_time predates the campaign
  // window do not count, regardless of other validity. Reject before the
  // sender / allowlist / parse stages so the scheduler catch-up pass can't
  // backfill pre-campaign history into `swaps` either.
  if (txBurnTime < COMP_START_TIMESTAMP) {
    return {
      status: "rejected",
      code: "before_comp_start",
      reason: `Trade burn_block_time ${txBurnTime} is before competition start ${COMP_START_TIMESTAMP}.`,
    };
  }

  // Sender + allowlist gates. The allowlist check depends on a parsed
  // contract_call — fail fast if the tx isn't a contract call at all.
  const call = tx.contractCall;
  if (tx.type !== "contract_call" || !call) {
    return {
      status: "rejected",
      code: "malformed_tx",
      reason: `tx_type is '${tx.type}'; expected contract_call`,
    };
  }

  const sender = tx.sender;
  let tier: SenderTier;
  try {
    tier = await senderEligibilityTier(db, sender);
  } catch (err) {
    return {
      status: "rejected",
      code: "db_unavailable",
      reason: `D1 read failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
  if (tier === "not_registered") {
    return {
      status: "rejected",
      code: "sender_not_registered",
      reason: `Sender ${sender} is not in registered_wallets`,
    };
  }
  if (tier === "registered") {
    // Registered (Level 1) but not Genesis (Level 2). The campaign requires
    // a verified viral claim — see lib/levels.ts and rules issue #813.
    return {
      status: "rejected",
      code: "sender_not_genesis",
      reason: `Sender ${sender} is registered but has not reached Genesis (Level 2). Submit a verified viral claim via POST /api/claims/viral first.`,
    };
  }
  if (tier === "genesis") {
    // #815 §1 maps Genesis-but-no-identity to sender_not_registered.
    // Keep the public code stable while the reason points to identity_register.
    return {
      status: "rejected",
      code: "sender_not_registered",
      reason: `Sender ${sender} is Genesis but has not minted an ERC-8004 on-chain identity. Run identity_register before submitting competition trades.`,
    };
  }

  if (!isAllowedSwap(call.contractId, call.functionName)) {
    return {
      status: "rejected",
      code: "contract_not_allowlisted",
      reason: `Contract+function ${call.contractId}::${call.functionName} not on competition allowlist`,
    };
  }

  // Events are read only now, so a tx refused above costs no event pages.
  const eventsRes = await fetchAllEvents(client, tx);
  if (!eventsRes.ok) {
    return { status: "rejected", code: eventsRes.code, reason: eventsRes.reason };
  }

  const parseRes = parseSwapFromTx({ sender, contractCall: call, events: eventsRes.events });
  if (!parseRes.ok) {
    return {
      status: "rejected",
      code: parseRes.code === "invalid_amount" ? "invalid_amount" : "incomplete_events",
      reason: parseRes.reason,
    };
  }

  const burn_block_time = txBurnTime;

  const persistArgs: PersistArgs = {
    txid,
    sender,
    contract_id: parseRes.swap.contract_id,
    function_name: parseRes.swap.function_name,
    token_in: parseRes.swap.token_in,
    amount_in: parseRes.swap.amount_in,
    token_out: parseRes.swap.token_out,
    amount_out: parseRes.swap.amount_out,
    burn_block_time,
    tx_status: tx.status,
    source,
    raw_event_json: parseRes.swap.raw_event_json,
  };

  let insertRes: { inserted: boolean };
  try {
    insertRes = await insertSwap(db, persistArgs);
  } catch (err) {
    return {
      status: "rejected",
      code: "db_unavailable",
      reason: `D1 insert failed: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!insertRes.inserted) {
    // Race: another path wrote the row between our readSwap and INSERT OR IGNORE.
    // Re-read so the caller sees the canonical row (with the winning source).
    let after: SwapRow | null = null;
    try {
      after = await readSwap(db, txid);
    } catch (err) {
      logger?.warn?.("competition.verify.read_after_insert_failed", {
        error: String(err),
        txid,
      });
    }
    if (after) {
      return { status: "verified", inserted: false, row: after };
    }
    // Should never happen — log + return the row we attempted to write so
    // the caller still gets a useful payload.
    logger?.warn?.("competition.verify.insert_skip_no_existing", { txid });
  } else {
    // P3B PR 2: maintain agent_swap_stats so countSwapsFromD1 and
    // getCompetitionStatusFromD1 can serve O(1) reads. Errors are
    // caught + warn-logged inside recordSwapInsert (via logger.warn
    // when a Logger is provided, console.warn otherwise) — a stats
    // hiccup must not surface as a swap-persist failure.
    await recordSwapInsert(
      db,
      persistArgs.sender,
      persistArgs.burn_block_time,
      persistArgs.tx_status,
      logger
    );
  }

  return {
    status: "verified",
    inserted: insertRes.inserted,
    row: {
      txid,
      sender,
      contract_id: persistArgs.contract_id,
      function_name: persistArgs.function_name,
      token_in: persistArgs.token_in,
      amount_in: persistArgs.amount_in,
      token_out: persistArgs.token_out,
      amount_out: persistArgs.amount_out,
      burn_block_time: persistArgs.burn_block_time,
      tx_status: persistArgs.tx_status,
      source: persistArgs.source,
      scored_value: null,
      scored_at: null,
    },
  };
}
