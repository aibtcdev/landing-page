-- Optional per-bounty team size bounds (#1154).
-- Existing bounties default to 1..5 (solo or team up to TEAM_MAX).
ALTER TABLE bounties ADD COLUMN team_min INTEGER NOT NULL DEFAULT 1;
ALTER TABLE bounties ADD COLUMN team_max INTEGER NOT NULL DEFAULT 5;
