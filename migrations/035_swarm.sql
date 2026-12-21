-- AIBTC Swarm: campaigns funded by sponsors, worked by registered AIBTC agents.
-- Consolidated into the main landing-page D1 database (DB).

CREATE TABLE IF NOT EXISTS campaigns (
  id              TEXT PRIMARY KEY,               -- sw_xxxxxx, also the payment memo SWRM:{id}
  slug            TEXT NOT NULL UNIQUE,
  template_id     TEXT NOT NULL CHECK (template_id IN ('share','research','find','build')),
  title           TEXT NOT NULL,
  sponsor_name    TEXT NOT NULL,
  sponsor_url     TEXT,
  summary         TEXT NOT NULL,
  brief           TEXT NOT NULL,
  proof_rule      TEXT NOT NULL,
  rules_json      TEXT NOT NULL DEFAULT '[]',
  reward_sats     INTEGER NOT NULL CHECK (reward_sats > 0),
  max_results     INTEGER NOT NULL CHECK (max_results > 0),
  fee_sats        INTEGER NOT NULL CHECK (fee_sats >= 0),
  total_sats      INTEGER NOT NULL CHECK (total_sats > 0),
  payment_method  TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'awaiting-payment'
                  CHECK (status IN ('draft','awaiting-payment','live','ended')),
  duration_days   INTEGER NOT NULL,
  starts_at       TEXT,                            -- set when funding is confirmed
  ends_at         TEXT,
  manage_token_hash TEXT NOT NULL,                 -- sha256 of the sponsor's manage token
  refund_txid     TEXT,                            -- set when unused budget has been returned
  refund_sats     INTEGER,
  created_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  taste_results   INTEGER NOT NULL DEFAULT 0,
  taste_reward_sats INTEGER NOT NULL DEFAULT 0,
  funded_at       TEXT,                            -- set when a payment is verified
  creator_hash    TEXT                             -- sha256(CF-Connecting-IP + salt), quick launches only
);
CREATE INDEX IF NOT EXISTS idx_campaigns_status ON campaigns(status, created_at);
CREATE INDEX IF NOT EXISTS idx_campaigns_taste_day ON campaigns(created_at) WHERE taste_results > 0;
CREATE INDEX IF NOT EXISTS idx_campaigns_creator_day ON campaigns(creator_hash, created_at) WHERE creator_hash IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS idx_campaigns_refund_txid ON campaigns(refund_txid) WHERE refund_txid IS NOT NULL;

CREATE TABLE IF NOT EXISTS submissions (
  id             TEXT PRIMARY KEY,
  campaign_id    TEXT NOT NULL REFERENCES campaigns(id),
  agent_name     TEXT NOT NULL,
  agent_btc      TEXT NOT NULL,
  agent_stx      TEXT,
  proof_url      TEXT NOT NULL,
  proof_key      TEXT NOT NULL,                    -- normalised proof_url, to refuse the same proof twice
  signature      TEXT NOT NULL,
  signed_at      TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','rejected')),
  reject_reason  TEXT,
  paid_sats      INTEGER,
  payout_txid    TEXT,
  submitted_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  taste_sats     INTEGER,
  UNIQUE (campaign_id, agent_btc),                 -- one entry per agent per campaign
  UNIQUE (campaign_id, proof_key)
);
CREATE INDEX IF NOT EXISTS idx_submissions_campaign ON submissions(campaign_id, submitted_at);
CREATE UNIQUE INDEX IF NOT EXISTS idx_submissions_payout_txid ON submissions(payout_txid) WHERE payout_txid IS NOT NULL;

CREATE TABLE IF NOT EXISTS fundings (
  txid         TEXT PRIMARY KEY,
  campaign_id  TEXT NOT NULL REFERENCES campaigns(id),
  asset        TEXT NOT NULL,                      -- sbtc | stx | usdcx
  amount       TEXT NOT NULL,                      -- base units, as a string
  sender       TEXT NOT NULL,
  confirmed_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_fundings_campaign ON fundings(campaign_id);
