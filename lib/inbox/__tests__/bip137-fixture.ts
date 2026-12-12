/**
 * Test fixture: a fixed key that makes real BIP-137 signatures, and its addresses.
 * One key, three address types: the header byte decides which one verification reports.
 */
import { secp256k1 } from "@noble/curves/secp256k1.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { p2pkh, p2sh, p2wpkh, NETWORK as BTC_NETWORK } from "@scure/btc-signer";

/**
 * Bitcoin signed-message hash, written out here (not imported from lib/bitcoin-verify)
 * so route tests that mock that module can still use the fixture. Messages under 253
 * bytes only (one-byte length).
 */
function bitcoinMessageHash(message: string): Uint8Array {
  const prefix = new TextEncoder().encode("\x18Bitcoin Signed Message:\n");
  const body = new TextEncoder().encode(message);
  if (body.length >= 0xfd) throw new Error("fixture: message too long");
  const data = new Uint8Array(prefix.length + 1 + body.length);
  data.set(prefix, 0);
  data[prefix.length] = body.length;
  data.set(body, prefix.length + 1);
  return sha256(sha256(data));
}

const SIGNER_KEY = new Uint8Array(32).fill(7);
const SIGNER_PUBKEY = secp256k1.getPublicKey(SIGNER_KEY, true);
const SEGWIT = p2wpkh(SIGNER_PUBKEY, BTC_NETWORK);

/** The fixture key's addresses. An agent registers by the bc1q one. */
export const SIGNER_KEY_ADDRESSES = {
  p2wpkh: SEGWIT.address!,
  p2pkh: p2pkh(SIGNER_PUBKEY, BTC_NETWORK).address!,
  p2shP2wpkh: p2sh(SEGWIT, BTC_NETWORK).address!,
};

/** BIP-137 header base per address type (compressed key): 31 P2PKH, 35 P2SH-P2WPKH, 39 P2WPKH. */
export const BIP137_HEADER = { p2pkh: 31, p2shP2wpkh: 35, p2wpkh: 39 } as const;

/** Sign `message` with the fixture key as a base64 BIP-137 signature with the given header base. */
export function signBip137(message: string, headerBase: number): string {
  const hash = bitcoinMessageHash(message);
  const recovered = secp256k1.sign(hash, SIGNER_KEY, { prehash: false, format: "recovered" });
  const sig = new Uint8Array(65);
  sig[0] = headerBase + recovered[0];
  sig.set(recovered.slice(1), 1);
  return Buffer.from(sig).toString("base64");
}
