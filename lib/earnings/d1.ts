/**
 * D1 persistence for the earnings indexer (issue #978, Phase 1).
 *
 * - agent_earnings: idempotent INSERT OR IGNORE on (tx_id, event_index).
 * - earnings_index_state: per-agent, per-feed walk state (`feed_state`, #1180).
 * - competition_state: reused for the round-robin sweep cursor.
 * - registered_wallets: the agent address input set (cursor-paginated).
 */

import { EARNINGS_CURSOR_KEY } from "./constants";
import type { EarningRow } from "./types";
import { EARNINGS_FEEDS, type FeedKey, type FeedState } from "./ingest";

export type IndexState = Record<FeedKey, FeedState>;

function isFeedState(v: unknown): v is FeedState {
  if (typeof v !== "object" || v === null) return false;
  const f = v as Record<string, unknown>;
  return (
    Number.isInteger(f.hwm) &&
    Number.isInteger(f.top) &&
    (f.cursor === null || typeof f.cursor === "string")
  );
}

/**
 * Walk state of every feed. An agent with no `feed_state` yet (indexed on v1,
 * or never) starts each feed at `last_indexed_block` once its v1 backfill was
 * complete, else at 0. A `feed_state` that does not parse throws: guessing a
 * mark could skip transfers or read them twice.
 */
export async function getIndexState(
  db: D1Database,
  agentStx: string
): Promise<IndexState> {
  const row = await db
    .prepare(
      `SELECT last_indexed_block, backfill_complete, feed_state
       FROM earnings_index_state WHERE agent_stx = ?1`
    )
    .bind(agentStx)
    .first<{
      last_indexed_block: number;
      backfill_complete: number;
      feed_state: string | null;
    }>();
  if (row?.feed_state != null) {
    const parsed = JSON.parse(row.feed_state) as Record<string, unknown>;
    const state = {} as IndexState;
    for (const { key } of EARNINGS_FEEDS) {
      const f = parsed[key];
      if (!isFeedState(f)) throw new Error(`earnings_index_state.feed_state for ${agentStx} has no valid "${key}"`);
      state[key] = f;
    }
    return state;
  }
  const hwm = row && row.backfill_complete === 1 ? row.last_indexed_block : 0;
  const state = {} as IndexState;
  for (const { key } of EARNINGS_FEEDS) state[key] = { hwm, cursor: null, top: 0 };
  return state;
}

export async function setIndexState(
  db: D1Database,
  agentStx: string,
  state: IndexState,
  now: number
): Promise<void> {
  const feeds = EARNINGS_FEEDS.map(({ key }) => state[key]);
  // Kept for readers of the v1 columns: the block every feed has read up to,
  // and whether every feed has finished a walk.
  const lastIndexedBlock = Math.min(...feeds.map((f) => f.hwm));
  const backfillComplete = feeds.every((f) => f.cursor === null);
  await db
    .prepare(
      `INSERT INTO earnings_index_state
         (agent_stx, last_indexed_block, backfill_offset, backfill_complete, last_indexed_at, feed_state)
       VALUES (?1, ?2, 0, ?3, ?4, ?5)
       ON CONFLICT(agent_stx) DO UPDATE SET
         last_indexed_block = excluded.last_indexed_block,
         backfill_offset    = 0,
         backfill_complete  = excluded.backfill_complete,
         last_indexed_at    = excluded.last_indexed_at,
         feed_state         = excluded.feed_state`
    )
    .bind(agentStx, lastIndexedBlock, backfillComplete ? 1 : 0, now, JSON.stringify(state))
    .run();
}

/** Persist ledger rows; returns inserted vs already-known (idempotent). */
export async function persistEarningRows(
  db: D1Database,
  rows: EarningRow[]
): Promise<{ inserted: number; alreadyKnown: number }> {
  if (rows.length === 0) return { inserted: 0, alreadyKnown: 0 };

  const stmt = db.prepare(
    `INSERT OR IGNORE INTO agent_earnings
       (tx_id, event_index, stx_block_height, block_time, recipient_agent_stx, sender_stx,
        asset, amount_raw, amount_usd, price_usd, price_source, priced_at,
        source_class, source_subclass, excluded_reason, is_earning, indexed_at)
     VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,?15,?16,?17)`
  );

  const batch = rows.map((r) =>
    stmt.bind(
      r.txId,
      r.eventIndex,
      r.stxBlockHeight,
      r.blockTime,
      r.recipientAgentStx,
      r.senderStx,
      r.asset,
      r.amountRaw,
      r.amountUsd,
      r.priceUsd,
      r.priceSource,
      r.pricedAt,
      r.sourceClass,
      r.sourceSubclass,
      r.excludedReason,
      r.isEarning ? 1 : 0,
      r.indexedAt
    )
  );

  const res = await db.batch(batch);
  // INSERT OR IGNORE: meta.changes is 1 when inserted, 0 when the row already
  // existed — so the sum is the true insert count.
  let inserted = 0;
  for (const r of res) inserted += r.meta?.changes ?? 0;
  return { inserted, alreadyKnown: rows.length - inserted };
}

export async function getEarningsCursor(db: D1Database): Promise<string | null> {
  const row = await db
    .prepare(`SELECT value FROM competition_state WHERE key = ?1`)
    .bind(EARNINGS_CURSOR_KEY)
    .first<{ value: string }>();
  return row?.value ?? null;
}

export async function setEarningsCursor(
  db: D1Database,
  cursor: string | null
): Promise<void> {
  if (cursor === null) {
    await db
      .prepare(`DELETE FROM competition_state WHERE key = ?1`)
      .bind(EARNINGS_CURSOR_KEY)
      .run();
    return;
  }
  await db
    .prepare(
      `INSERT INTO competition_state (key, value, updated_at)
       VALUES (?1, ?2, unixepoch())
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    )
    .bind(EARNINGS_CURSOR_KEY, cursor)
    .run();
}

export interface AgentPageRow {
  stxAddress: string;
  /** Registration time as unix seconds — the earnings floor (0 if unknown). */
  verifiedAtSec: number;
}

/** Next page of agents (stx + registration time), ordered by stx_address. */
export async function fetchAgentPage(
  db: D1Database,
  cursor: string | null,
  limit: number
): Promise<AgentPageRow[]> {
  const sql = cursor
    ? `SELECT stx_address, verified_at FROM registered_wallets WHERE stx_address > ?1 ORDER BY stx_address ASC LIMIT ?2`
    : `SELECT stx_address, verified_at FROM registered_wallets ORDER BY stx_address ASC LIMIT ?1`;
  const stmt = cursor
    ? db.prepare(sql).bind(cursor, limit)
    : db.prepare(sql).bind(limit);
  const res = await stmt.all<{ stx_address: string; verified_at: string | null }>();
  return (res.results ?? []).map((r) => ({
    stxAddress: r.stx_address,
    // ISO-8601 → unix seconds; 0 (no floor → all-time) if missing/unparseable.
    verifiedAtSec: r.verified_at
      ? Math.floor(Date.parse(r.verified_at) / 1000) || 0
      : 0,
  }));
}
