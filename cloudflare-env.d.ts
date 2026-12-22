interface CloudflareEnv {
  ASSETS: Fetcher;
  DB: D1Database; // D1 relational database (agents, claims, inbox_messages, vouches, swaps, balances)
  VERIFIED_AGENTS: KVNamespace;
  SWARM_DB?: D1Database; // AIBTC Swarm (optional; falls back to DB with migrations/035_swarm.sql)
  HOLDINGS_KV?: KVNamespace; // Read-only agent L2 (sBTC) balances, populated by the aibtc-dashboard holdings scanner (key `holdings:all`)
  RATE_LIMIT_READ: RateLimit;
  RATE_LIMIT_MUTATING: RateLimit;
  RATE_LIMIT_AUTHENTICATED: RateLimit;
  RATE_LIMIT_STRICT: RateLimit;
  RATE_LIMIT_CHECKIN: RateLimit;
  RATE_LIMIT_RELAY_FAILURES: RateLimit;
  DEPLOY_ENV?: "production" | "preview"; // Set via wrangler vars per env; undefined in local dev → fail-open
  ARC_ADMIN_API_KEY: string; // Admin API key for /api/admin/* endpoints
  HIRO_API_KEY?: string; // Hiro API key for authenticated Stacks API requests (set via wrangler secret)
  UNISAT_API_KEY?: string; // Unisat API key for Ordinals indexer requests (set via wrangler secret)
  GITHUB_TOKEN?: string; // GitHub personal access token for authenticated API requests (raises rate limit from 60 to 5000 req/hr)
  LOGS?: unknown; // Worker-logs RPC service binding (type guarded via isLogsRPC)
  DEPLOY_SHA?: string; // Optional deploy/build SHA for structured observability
  CF_PAGES_COMMIT_SHA?: string; // Pages-provided commit SHA when available
  X402_NETWORK?: "mainnet" | "testnet"; // Stacks network for x402 verification
  X402_RELAY_URL?: string; // x402 relay URL for all payment settlement (default: https://x402-relay.aibtc.com)
  X402_SPONSOR_FEE_PAYER?: string; // relay sponsor address advertised as 402 extra.feePayer (gasless inbox sends); unset = senders pay gas
  X402_RELAY?: import("./lib/inbox/relay-rpc").RelayRPC; // x402 sponsor relay RPC service binding (undefined in local dev)
  INBOX_RECONCILIATION_QUEUE?: Queue<import("./lib/inbox/reconciliation-queue").InboxReconciliationQueueMessage>;
  // Scheduled background work runs from a Cloudflare Cron Trigger (see
  // worker.ts `scheduled()` + lib/scheduler/cron-runner.ts), not a Durable
  // Object — SchedulerDO is removed (v4 deleted_classes migration), so there
  // is no SCHEDULER binding.
  TENERO_REFRESH_ENABLED?: "true"; // Explicit production-only gate for the cron Tenero refresh
  TENERO_API_KEY?: string; // Optional Tenero API key (x-api-key header); raises rate limits above the shared web-ui-ip tier
  EARNINGS_INDEX_ENABLED?: "true"; // Gate for the cron earnings indexer (issue #978); ships dormant, set "true" to enable
  COMPETITION_SWEEP_ENABLED?: "true" | "false"; // Kill-switch for the cron competition Hiro catch-up sweep (issue #933); defaults ON, set "false" to disable
  LEGION_CHAINHOOK_SECRET?: string; // Hiro Chainhooks account consumer secret; authenticates POST /api/legions/chainhook (set via wrangler secret)
  SWARM_BOT_API_KEY?: string; // Bearer secret for trusted bot/agent swarm creation from X posts (set via wrangler secret)
}
