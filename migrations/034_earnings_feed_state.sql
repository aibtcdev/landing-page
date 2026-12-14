-- 034_earnings_feed_state.sql: per-asset walk state for the earnings indexer (#1180)
--
-- Hiro's v3 API replaces the v1 `transactions_with_transfers` list (offset
-- paging) with one transfer list per asset (cursor paging). The indexer walks
-- each list on its own, so it keeps a high-water mark, and while a deep walk
-- is under way a resume cursor, per list:
--
--   {"stx":{"hwm":n,"cursor":s|null,"top":n},"sbtc":{...},"aeusdc":{...}}
--
-- NULL (every row before this deploy) means "not walked on v3 yet": each list
-- starts from `last_indexed_block` when `backfill_complete = 1`, else from 0.
-- `last_indexed_block` is kept up to date (the lowest of the three marks) and
-- `backfill_offset` is no longer used.
--
-- Before deploying: SELECT COUNT(*) FROM earnings_index_state
--   WHERE backfill_complete = 0 AND backfill_offset > 0;
-- must be 0. Such an agent's v1 backfill wrote rows the v3 walk would read
-- again under a different event_index (see lib/earnings/types.ts).

ALTER TABLE earnings_index_state ADD COLUMN feed_state TEXT;
