-- AIBTC Swarm: instant launch with a platform-paid taste.
-- A taste swarm is status 'live' with funded_at NULL: agents can work it, the
-- platform pays the first taste_results verified entries at taste_reward_sats,
-- and the sponsor tops up (funded_at set) to keep it going.

ALTER TABLE campaigns ADD COLUMN taste_results INTEGER NOT NULL DEFAULT 0;
ALTER TABLE campaigns ADD COLUMN taste_reward_sats INTEGER NOT NULL DEFAULT 0;
ALTER TABLE campaigns ADD COLUMN funded_at TEXT;          -- set when a payment is verified
ALTER TABLE campaigns ADD COLUMN creator_hash TEXT;       -- sha256(CF-Connecting-IP + salt), quick launches only

-- Everything already live or ended was funded the old way, at its start.
UPDATE campaigns SET funded_at = starts_at WHERE status IN ('live','ended') AND funded_at IS NULL;

-- Platform-wide taste slots used today: WHERE taste_results > 0 AND created_at >= {UTC midnight}.
CREATE INDEX idx_campaigns_taste_day ON campaigns(created_at) WHERE taste_results > 0;
-- Quick launches per creator today: WHERE creator_hash = ? AND created_at >= {UTC midnight}.
CREATE INDEX idx_campaigns_creator_day ON campaigns(creator_hash, created_at) WHERE creator_hash IS NOT NULL;

-- Set when an entry is verified while its campaign is unfunded: the entry is a
-- taste result and is paid this amount by the platform, whatever happens later.
ALTER TABLE submissions ADD COLUMN taste_sats INTEGER;
