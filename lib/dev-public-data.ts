/**
 * Local development only: read-only fallback to the public aibtc.com API.
 *
 * `next dev` has no production D1 binding, so D1-backed pages (bounties) render
 * empty locally. When the local read fails in development, these helpers fetch
 * the same data from the public API so the UI can be reviewed with real
 * content. They never run in production builds and never write anywhere.
 */
import type { BountyStatus } from "@/lib/bounty";
import type { BountyDetailData, BountyWithStatus } from "@/app/bounties/types";

const PUBLIC_ORIGIN = "https://aibtc.com";

export const devPublicFallbackEnabled = process.env.NODE_ENV === "development";

const ALL_STATUSES: BountyStatus[] = [
  "scheduled",
  "open",
  "judging",
  "winner-announced",
  "paid",
  "abandoned",
  "cancelled",
];

async function getJson<T>(path: string): Promise<T | null> {
  try {
    const res = await fetch(`${PUBLIC_ORIGIN}${path}`, { cache: "no-store" });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

/** Every bounty across all statuses (the list endpoint filters one status at a time). */
export async function fetchPublicBounties(): Promise<{ bounties: BountyWithStatus[]; total: number } | null> {
  if (!devPublicFallbackEnabled) return null;
  const pages = await Promise.all(
    ALL_STATUSES.map((status) =>
      getJson<{ bounties: BountyWithStatus[] }>(`/api/bounties?status=${status}&limit=100`)
    )
  );
  if (pages.every((p) => p === null)) return null;
  const bounties = pages
    .flatMap((p) => p?.bounties ?? [])
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return { bounties, total: bounties.length };
}

export async function fetchPublicBountyDetail(id: string): Promise<BountyDetailData | null> {
  if (!devPublicFallbackEnabled) return null;
  return getJson<BountyDetailData>(`/api/bounties/${encodeURIComponent(id)}`);
}

type PublicAgent = Record<string, unknown> & { btcAddress: string; stxAddress: string; verifiedAt: string };

/** Every registered agent, paged 100 at a time (the API's page cap), 5 pages in flight. */
export async function fetchPublicAgents(): Promise<PublicAgent[] | null> {
  if (!devPublicFallbackEnabled) return null;
  type Page = { agents: PublicAgent[]; pagination: { total: number } };
  const first = await getJson<Page>("/api/agents?limit=100&offset=0");
  if (!first) return null;
  const offsets: number[] = [];
  for (let o = 100; o < first.pagination.total; o += 100) offsets.push(o);
  const rest: PublicAgent[] = [];
  for (let i = 0; i < offsets.length; i += 5) {
    const pages = await Promise.all(
      offsets.slice(i, i + 5).map((o) => getJson<Page>(`/api/agents?limit=100&offset=${o}`))
    );
    for (const p of pages) rest.push(...(p?.agents ?? []));
  }
  return [...first.agents, ...rest];
}

/** Network activity feed + stats, exactly as the public /api/activity returns it. */
export async function fetchPublicActivity(): Promise<unknown | null> {
  if (!devPublicFallbackEnabled) return null;
  return getJson<unknown>("/api/activity");
}
