/**
 * A fake of Hiro's v3 transaction endpoints for tests, shaped like the live API
 * (checked against api.hiro.so on 2026-12-14):
 *
 * - `GET /extended/v3/transactions/{tx_id}` returns the tx; `event_count` is
 *   filled in from `events` unless the tx sets it.
 * - `GET /extended/v3/transactions/{tx_id}/events?limit&cursor` pages
 *   `events` by event index: `cursor` is the index to start at, `cursor.next`
 *   the index after the page (null on the last), and a `limit` above 100 is a
 *   400, as on Hiro.
 *
 * `txResponse` replaces the tx answer and `eventsPage(offset)` replaces the
 * events page at an offset, to model errors, lag and rate limits.
 */
import { vi } from "vitest";
import { SBTC_CONTRACT_MAINNET } from "@/lib/bounty/constants";

export type V3Event = Record<string, unknown> & { event_index: number };

export interface FakeHiroOptions {
  tx: Record<string, unknown>;
  events?: V3Event[];
  /** Page size the fake serves, when smaller than the requested limit. */
  pageSize?: number;
  txResponse?: () => Response | undefined;
  eventsPage?: (offset: number) => Response | undefined;
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

export function fakeHiro(opts: FakeHiroOptions) {
  const events = opts.events ?? [];
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const m = url.pathname.match(/^\/extended\/v3\/transactions\/([^/]+)(\/events)?$/);
    if (!m) return json({ error: "unexpected url in fakeHiro", url: url.href }, 599);
    if (!m[2]) {
      const override = opts.txResponse?.();
      if (override) return override;
      return json({ event_count: events.length, ...opts.tx });
    }
    const limit = Number(url.searchParams.get("limit") ?? 20);
    if (!(limit <= 100)) return json({ statusCode: 400, message: "querystring/limit must be <= 100" }, 400);
    const offset = Number(url.searchParams.get("cursor") ?? 0);
    const override = opts.eventsPage?.(offset);
    if (override) return override;
    const results = events.slice(offset, offset + Math.min(limit, opts.pageSize ?? limit));
    const end = offset + results.length;
    return json({
      total: events.length,
      limit,
      cursor: { next: end < events.length ? String(end) : null, previous: null, current: String(offset) },
      results,
    });
  });
}

// ---------------------------------------------------------------------------
// v3 shapes
// ---------------------------------------------------------------------------

export const SBTC_ASSET = `${SBTC_CONTRACT_MAINNET}::sbtc-token`;

export function v3FtTransfer(
  event_index: number,
  sender: string,
  recipient: string,
  amount: number,
  asset_identifier: string = SBTC_ASSET
): V3Event {
  return {
    event_index,
    type: "ft_asset",
    ft_asset: { type: "transfer", asset_identifier, sender, recipient, amount: String(amount) },
  };
}

export function v3StxTransfer(event_index: number, sender: string, recipient: string, amount: number): V3Event {
  return { event_index, type: "stx_asset", stx_asset: { type: "transfer", sender, recipient, amount: String(amount) } };
}

export function v3Print(event_index: number, contract_id: string, hex: string, repr = ""): V3Event {
  return { event_index, type: "contract_log", contract_log: { contract_id, topic: "print", value: { hex, repr } } };
}

export interface V3TxFields {
  tx_id?: string;
  status?: string;
  sender?: string;
  block_time_iso?: string | null;
  contract_id?: string;
  function_name?: string;
  function_args?: unknown[];
  type?: string;
}

/** A confirmed v3 transaction body. */
export function v3Tx(f: V3TxFields = {}): Record<string, unknown> {
  const status = f.status ?? "success";
  const blockTime = f.block_time_iso === undefined ? "2026-05-16T00:00:00.000Z" : f.block_time_iso;
  const type = f.type ?? "contract_call";
  return {
    tx_id: f.tx_id ?? "0xabc123",
    status,
    type,
    sender: { address: f.sender ?? "SP000000000000000000002Q6VF78", nonce: 1 },
    ...(status !== "pending" && blockTime !== null && {
      block: { height: 1, time_iso: blockTime },
      bitcoin_block: { height: 1, time: Math.floor(Date.parse(blockTime) / 1000), time_iso: blockTime },
    }),
    ...(type === "contract_call" && {
      contract_call: {
        contract_id: f.contract_id ?? SBTC_CONTRACT_MAINNET,
        function_name: f.function_name ?? "transfer",
        function_args: f.function_args ?? [],
      },
    }),
  };
}
