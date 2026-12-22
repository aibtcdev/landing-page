-- AIBTC Swarm: store source X post metadata for bot-launched swarms and deduplicate by tweet ID.
ALTER TABLE campaigns ADD COLUMN source_post_id TEXT;
ALTER TABLE campaigns ADD COLUMN source_post_url TEXT;
ALTER TABLE campaigns ADD COLUMN source_author_handle TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_campaigns_source_post_id
  ON campaigns(source_post_id)
  WHERE source_post_id IS NOT NULL;
