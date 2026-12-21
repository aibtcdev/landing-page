-- AIBTC Swarm: store the sponsor's verified Stacks address on each campaign.
ALTER TABLE campaigns ADD COLUMN creator_address TEXT;
