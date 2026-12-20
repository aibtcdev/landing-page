/**
 * Read a Stacks transaction from Hiro's v3 API.
 *
 * `lib/hiro/` is the only code that knows Hiro's response shapes and what each
 * Hiro status means. Callers read the `StacksTx` it returns and map a
 * `HiroFailure` to their own codes; they never see a Hiro field name.
 *
 * A response that is missing a field the verifiers need is a clear
 * `unavailable` failure naming the field, never a default: a payment check
 * must not pass or fail on a value Hiro did not send.
 *
 * Docs: https://docs.hiro.so/en/apis/stacks-blockchain-api/v1-to-v3-migration
 */

import {
  buildHiroHeaders,
  retryAfterSeconds,
  stacksApiFetch,
  type StacksApiFetchConfig,
} from "@/lib/stacks-api-fetch";
import { STACKS_API_BASE } from "@/lib/identity/constants";

/** One argument of a contract call, as Hiro returns it. `hex` is the serialized Clarity value. */
export interface FunctionArg {
  name: string;
  type: string;
  hex: string;
  repr: string;
}

/** Native STX transfer details, present when `type === "token_transfer"` and Hiro returned `token_transfer`. */
export interface TokenTransfer {
  recipient: string;
  amount: string;
  memoHex: string | null;
  memoRepr: string | null;
}

/** A Stacks transaction, reduced to what the payment verifiers read. */
export interface StacksTx {
  /** Hiro's canonical `tx_id` (0x-prefixed): store this, not the caller's input. */
  txid: string;
  /** `success`, `pending`, or an abort / drop status. */
  status: string;
  /** `contract_call`, `token_transfer`, ... */
  type: string;
  sender: string;
  /**
   * When the tx landed: the Stacks block time (`block.time_iso`), which can be
   * 30+ minutes after the Bitcoin block it is anchored to. Always set when
   * `status` is `success`; may be null otherwise.
   */
  blockTimeIso: string | null;
  /** Stacks block height; null until the tx is in a block. */
  blockHeight: number | null;
  /**
   * Unix seconds of the Bitcoin block the tx is anchored to
   * (`bitcoin_block.time`), for callers that date by burn time (the trading
   * competition). Null when Hiro sent none; this module never requires it.
   */
  burnBlockTime: number | null;
  /** Events the tx emitted; read them with `loadTxEvents`. Always set when `status` is `success`, else 0 if Hiro sent none. */
  eventCount: number;
  contractCall: { contractId: string; functionName: string; args: FunctionArg[] } | null;
  tokenTransfer?: TokenTransfer | null;
}

/**
 * Why Hiro could not answer. `not_found` and `rejected` are about the txid and
 * final; `rate_limited` and `unavailable` are about the path to Hiro and
 * retryable.
 */
export type HiroFailure =
  | { kind: "not_found" }
  /** 400 / 422: Hiro refused the request itself (e.g. a txid that is not 64 hex characters). */
  | { kind: "rejected"; status: number }
  | { kind: "rate_limited"; retryAfterSeconds: number }
  /** Network error, timeout, any other status, or a response missing a field we need. */
  | { kind: "unavailable"; detail: string };

export type HiroRead<T> = { ok: true; value: T } | { ok: false; failure: HiroFailure };

export interface HiroClient {
  /** `STACKS_API_BASE` or `STACKS_API_TESTNET_BASE`. */
  apiBase: string;
  /** Sends one GET. Production passes `stacksApiFetch` with the Hiro key headers. */
  fetch: (url: string) => Promise<Response>;
}

/** A Hiro client that sends `headers` with every request through `fetchFn`. */
export function hiroClient(
  apiBase: string,
  fetchFn: (url: string, init: RequestInit) => Promise<Response>,
  headers: Record<string, string>
): HiroClient {
  const init: RequestInit = { method: "GET", headers: { Accept: "application/json", ...headers } };
  return { apiBase, fetch: (url) => fetchFn(url, init) };
}

/** A mainnet Hiro client over `stacksApiFetch` (with `config`), sending the API key. */
export function keyedHiroClient(apiKey: string | undefined, config: StacksApiFetchConfig = {}): HiroClient {
  return hiroClient(STACKS_API_BASE, (url, init) => stacksApiFetch(url, init, config), buildHiroHeaders(apiKey));
}

/** `0x` + lowercase hex. Hiro redirects a txid without the prefix, so send it with one. */
export function normalizeTxid(txid: string): string {
  return `0x${txid.trim().replace(/^0x/i, "").toLowerCase()}`;
}

export function txUrl(apiBase: string, txid: string): string {
  return `${apiBase}/extended/v3/transactions/${encodeURIComponent(normalizeTxid(txid))}`;
}

/** Classify a non-ok Hiro response. The body is released; headers stay readable. */
export async function hiroFailure(res: Response): Promise<HiroFailure> {
  await res.body?.cancel().catch(() => {});
  if (res.status === 404) return { kind: "not_found" };
  if (res.status === 400 || res.status === 422) return { kind: "rejected", status: res.status };
  if (res.status === 429) return { kind: "rate_limited", retryAfterSeconds: retryAfterSeconds(res) };
  return { kind: "unavailable", detail: `Hiro returned HTTP ${res.status}` };
}

/** GET a Hiro URL and read its JSON body, classifying every failure. */
export async function getJson(client: HiroClient, url: string): Promise<HiroRead<unknown>> {
  let res: Response;
  try {
    res = await client.fetch(url);
  } catch (err) {
    return { ok: false, failure: { kind: "unavailable", detail: `Could not reach Hiro: ${String(err)}` } };
  }
  if (!res.ok) return { ok: false, failure: await hiroFailure(res) };
  try {
    return { ok: true, value: await res.json() };
  } catch {
    return { ok: false, failure: { kind: "unavailable", detail: "Hiro returned a response that is not JSON" } };
  }
}

/** Fetch a transaction, with its contract-call arguments. */
export async function fetchStacksTx(client: HiroClient, txid: string): Promise<HiroRead<StacksTx>> {
  const body = await getJson(client, `${txUrl(client.apiBase, txid)}?include=function_args`);
  return body.ok ? parseStacksTx(body.value) : body;
}

type Json = Record<string, unknown>;

const isObj = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

function missing(field: string): HiroRead<never> {
  return {
    ok: false,
    failure: { kind: "unavailable", detail: `Hiro's transaction response has no ${field}` },
  };
}

/** Parse a v3 `GET /extended/v3/transactions/{tx_id}` body. Exported for tests. */
export function parseStacksTx(body: unknown): HiroRead<StacksTx> {
  if (!isObj(body)) return missing("body");
  const txid = str(body.tx_id);
  if (!txid) return missing("tx_id");
  const status = str(body.status);
  if (!status) return missing("status");
  const type = str(body.type);
  if (!type) return missing("type");
  const sender = isObj(body.sender) ? str(body.sender.address) : undefined;
  if (!sender) return missing("sender.address");

  // A successful tx is what the checks go on to read, so its block time and
  // event count must be there. Any other status (pending, aborted, dropped,
  // replaced) is refused on its status alone, whatever else Hiro sends.
  // The Stacks block time only: the Bitcoin block time can lag it by 30+
  // minutes, so standing in for it would misdate the payment.
  const blockTimeIso = (isObj(body.block) ? str(body.block.time_iso) : undefined) ?? null;
  if (status === "success" && blockTimeIso === null) return missing("block.time_iso");
  const eventCount = typeof body.event_count === "number" ? body.event_count : null;
  if (status === "success" && eventCount === null) return missing("event_count");
  const blockHeight = isObj(body.block) && typeof body.block.height === "number" ? body.block.height : null;
  const burnBlockTime =
    isObj(body.bitcoin_block) && typeof body.bitcoin_block.time === "number" ? body.bitcoin_block.time : null;

  let contractCall: StacksTx["contractCall"] = null;
  if (type === "contract_call") {
    const cc = body.contract_call;
    if (!isObj(cc)) return missing("contract_call");
    const contractId = str(cc.contract_id);
    const functionName = str(cc.function_name);
    if (!contractId || !functionName) return missing("contract_call.contract_id / function_name");
    if (!Array.isArray(cc.function_args)) return missing("contract_call.function_args");
    const args: FunctionArg[] = [];
    for (const a of cc.function_args) {
      const name = isObj(a) ? str(a.name) : undefined;
      const hex = isObj(a) ? str(a.hex) : undefined;
      if (!isObj(a) || !name || !hex) return missing("contract_call.function_args[].name / hex");
      args.push({ name, hex, type: str(a.type) ?? "", repr: str(a.repr) ?? "" });
    }
    contractCall = { contractId, functionName, args };
  }

  let tokenTransfer: TokenTransfer | undefined;
  if (type === "token_transfer" && isObj(body.token_transfer)) {
    const tt = body.token_transfer;
    const recipient = str(tt.recipient) ?? str(tt.recipient_address);
    const amount = str(tt.amount);
    if (recipient && amount) {
      let memoHex: string | null = null;
      let memoRepr: string | null = null;
      if (isObj(tt.memo)) {
        memoHex = str(tt.memo.hex) ?? null;
        memoRepr = str(tt.memo.repr) ?? null;
      } else if (typeof tt.memo === "string") {
        memoHex = tt.memo.startsWith("0x") ? tt.memo : null;
        memoRepr = tt.memo.startsWith("0x") ? null : tt.memo;
      }
      tokenTransfer = { recipient, amount, memoHex, memoRepr };
    }
  }

  return {
    ok: true,
    value: {
      txid,
      status,
      type,
      sender,
      blockTimeIso,
      blockHeight,
      burnBlockTime,
      eventCount: eventCount ?? 0,
      contractCall,
      ...(tokenTransfer ? { tokenTransfer } : {}),
    },
  };
}
