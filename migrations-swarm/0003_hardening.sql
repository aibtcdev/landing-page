-- AIBTC Swarm: enforce one-to-one payout and refund transaction IDs at the DB layer.
CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_payout_txid
  ON submissions(payout_txid) WHERE payout_txid IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_campaigns_refund_txid
  ON campaigns(refund_txid) WHERE refund_txid IS NOT NULL;
