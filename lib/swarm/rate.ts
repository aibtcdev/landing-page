/** Live BTC/USD spot from Coinbase, edge-cached 5 minutes. null when unavailable. */
export async function getBtcUsd(): Promise<number | null> {
  try {
    const res = await fetch("https://api.coinbase.com/v2/prices/BTC-USD/spot", {
      signal: AbortSignal.timeout(5_000),
      cf: { cacheTtl: 300, cacheEverything: true },
    } as RequestInit);
    if (!res.ok) return null;
    const body = (await res.json()) as { data?: { amount?: string } };
    const n = Number(body.data?.amount);
    return Number.isFinite(n) && n > 1_000 ? n : null;
  } catch {
    return null;
  }
}
