/**
 * Read what Hiro's v3 API knows about a principal: token balances, NFT
 * holdings, its transactions, and its token transfers.
 *
 * Same contract as `./transactions`: every Hiro status is classified once into
 * a `HiroFailure`, and a response missing a field a caller needs is an
 * `unavailable` failure naming it, never a default.
 *
 * v3 lists page by cursor, newest first: `cursor.next` reads older entries and
 * is null on the last page. v3 has no offset paging (an `offset` is ignored).
 *
 * Docs: https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration
 */

import { getJson, type HiroClient, type HiroRead } from "./transactions";

type Json = Record<string, unknown>;
const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);
const digits = (v: unknown): string | undefined => (typeof v === "string" && /^\d+$/.test(v) ? v : undefined);

/**
 * Largest `limit` sent on a principal list. Hiro caps `transactions` and
 * `transfers/stx/inbound` at 50 and answers 400 above it (checked 2026-12-14);
 * the FT lists allow 100. One cap for all keeps every list valid.
 */
export const PRINCIPAL_PAGE_MAX = 50;

function unavailable(what: string): HiroRead<never> {
  return { ok: false, failure: { kind: "unavailable", detail: `Hiro's ${what}` } };
}

function principalUrl(client: HiroClient, principal: string, path: string): string {
  return `${client.apiBase}/extended/v3/principals/${encodeURIComponent(principal)}${path}`;
}

function pageQuery(limit: number, cursor: string | null, extra = ""): string {
  const q = `limit=${Math.min(limit, PRINCIPAL_PAGE_MAX)}${extra}`;
  return cursor ? `${q}&cursor=${encodeURIComponent(cursor)}` : q;
}

/** Results and next cursor of a v3 list, or null when the body is not one. */
function listOf(body: unknown): { results: unknown[]; nextCursor: string | null } | null {
  if (!isObj(body) || !Array.isArray(body.results)) return null;
  const next = isObj(body.cursor) ? body.cursor.next : undefined;
  return { results: body.results, nextCursor: typeof next === "string" && next !== "" ? next : null };
}

export interface Page<T> {
  items: T[];
  /** Cursor for the next (older) page; null when this is the last one. */
  nextCursor: string | null;
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------

/** A principal's balance of one fungible token, in base units as decimal digits. */
export async function fetchFtBalance(
  client: HiroClient,
  principal: string,
  assetId: string
): Promise<HiroRead<string>> {
  const body = await getJson(client, principalUrl(client, principal, `/balances/ft/${encodeURIComponent(assetId)}`));
  if (!body.ok) return body;
  const balance = isObj(body.value) ? digits(body.value.balance) : undefined;
  return balance ? { ok: true, value: balance } : unavailable("FT balance response has no balance");
}

/** One NFT a principal holds. `repr` is the Clarity value of its id, e.g. `u5`. */
export interface NftHolding {
  assetId: string;
  hex: string;
  repr: string;
}

/** NFTs of one asset class a principal holds (the first `limit`). */
export async function fetchNftHoldings(
  client: HiroClient,
  principal: string,
  assetId: string,
  limit = 1
): Promise<HiroRead<NftHolding[]>> {
  const body = await getJson(
    client,
    principalUrl(client, principal, `/balances/nft?${pageQuery(limit, null, `&asset_identifier=${encodeURIComponent(assetId)}`)}`)
  );
  if (!body.ok) return body;
  const list = listOf(body.value);
  if (!list) return unavailable("NFT holdings response has no results");
  const items: NftHolding[] = [];
  for (const r of list.results) {
    const id = isObj(r) ? str(r.asset_identifier) : undefined;
    const value = isObj(r) && isObj(r.value) ? r.value : undefined;
    const hex = value ? str(value.hex) : undefined;
    const repr = value ? str(value.repr) : undefined;
    if (!id || !hex || repr === undefined) return unavailable("NFT holding has no asset_identifier or value");
    items.push({ assetId: id, hex, repr });
  }
  return { ok: true, value: items };
}

// ---------------------------------------------------------------------------
// Transactions
// ---------------------------------------------------------------------------

/** A transaction in a principal's history, reduced to what the sweeps read. */
export interface PrincipalTx {
  txid: string;
  status: string;
  type: string;
  contractCall: { contractId: string; functionName: string } | null;
}

/** One page of the transactions a principal sent or was involved in, newest first. */
export async function fetchPrincipalTxs(
  client: HiroClient,
  principal: string,
  opts: { limit: number; cursor?: string | null }
): Promise<HiroRead<Page<PrincipalTx>>> {
  const body = await getJson(
    client,
    principalUrl(client, principal, `/transactions?${pageQuery(opts.limit, opts.cursor ?? null)}`)
  );
  if (!body.ok) return body;
  const list = listOf(body.value);
  if (!list) return unavailable("transactions response has no results");
  const items: PrincipalTx[] = [];
  for (const r of list.results) {
    const tx = isObj(r) && isObj(r.transaction) ? r.transaction : undefined;
    const txid = tx ? str(tx.tx_id) : undefined;
    const status = tx ? str(tx.status) : undefined;
    const type = tx ? str(tx.type) : undefined;
    if (!tx || !txid || !status || !type) return unavailable("transaction list entry has no tx_id, status or type");
    let contractCall: PrincipalTx["contractCall"] = null;
    if (type === "contract_call") {
      const cc = isObj(tx.contract_call) ? tx.contract_call : undefined;
      const contractId = cc ? str(cc.contract_id) : undefined;
      const functionName = cc ? str(cc.function_name) : undefined;
      if (!contractId || !functionName) return unavailable(`contract call ${txid} has no contract_id or function_name`);
      contractCall = { contractId, functionName };
    }
    items.push({ txid, status, type, contractCall });
  }
  return { ok: true, value: { items, nextCursor: list.nextCursor } };
}

// ---------------------------------------------------------------------------
// Transfers
// ---------------------------------------------------------------------------

/**
 * A token transfer event involving a principal. Only confirmed (canonical)
 * events are listed. `sender` is null on a mint, `recipient` on a burn.
 */
export interface PrincipalTransfer {
  txid: string;
  /** The event's index in its transaction: with `txid`, a unique key for the transfer. */
  eventIndex: number;
  sender: string | null;
  recipient: string | null;
  /** Base units as decimal digits. */
  amount: string;
  blockHeight: number;
  /** Unix seconds of the Stacks block. */
  blockTime: number;
}

/** Which transfer list to read: STX received, or one fungible token sent and received. */
export type TransferFeed = { kind: "stx_inbound" } | { kind: "ft"; assetId: string };

function feedPath(feed: TransferFeed): string {
  return feed.kind === "stx_inbound" ? "/transfers/stx/inbound" : `/transfers/ft/${encodeURIComponent(feed.assetId)}`;
}

/** One page of a principal's transfers in `feed`, newest first. */
export async function fetchTransfers(
  client: HiroClient,
  principal: string,
  feed: TransferFeed,
  opts: { limit: number; cursor?: string | null }
): Promise<HiroRead<Page<PrincipalTransfer>>> {
  const body = await getJson(
    client,
    principalUrl(client, principal, `${feedPath(feed)}?${pageQuery(opts.limit, opts.cursor ?? null)}`)
  );
  if (!body.ok) return body;
  const list = listOf(body.value);
  if (!list) return unavailable("transfers response has no results");
  const items: PrincipalTransfer[] = [];
  for (const r of list.results) {
    const t = isObj(r) ? r : {};
    const tx = isObj(t.transaction) ? t.transaction : {};
    const block = isObj(t.block) ? t.block : {};
    const txid = str(tx.tx_id);
    const eventIndex = tx.event_index;
    const amount = digits(t.amount);
    const { height, time } = block;
    if (!txid || typeof eventIndex !== "number" || !amount || typeof height !== "number" || typeof time !== "number") {
      return unavailable("transfer entry has no transaction.tx_id / event_index, amount or block height / time");
    }
    const sender = t.sender == null ? null : str(t.sender);
    const recipient = t.recipient == null ? null : str(t.recipient);
    if (sender === undefined || recipient === undefined) return unavailable(`transfer ${txid}:${eventIndex} has a malformed sender or recipient`);
    items.push({ txid, eventIndex, sender, recipient, amount, blockHeight: height, blockTime: time });
  }
  return { ok: true, value: { items, nextCursor: list.nextCursor } };
}
