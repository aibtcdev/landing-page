import { Address, NETWORK } from "@scure/btc-signer";

/**
 * Shared checksum-verified Bitcoin mainnet address helpers.
 *
 * Uses `@scure/btc-signer`'s `Address(NETWORK).decode` instead of
 * hand-written regexes. Separated from `stacks-address.ts` so client
 * components that only need Stacks validation do not bundle `@scure/btc-signer`.
 */

function decodeMainnetBtcAddress(address: string) {
  try {
    return Address(NETWORK).decode(address);
  } catch {
    return null;
  }
}

/** A valid Bitcoin mainnet address of any supported type (pkh, sh, wpkh, wsh, tr). */
export function isBtcMainnetAddress(address: string): boolean {
  return decodeMainnetBtcAddress(address) !== null;
}

/**
 * A valid lowercase Bitcoin Native SegWit mainnet address (`bc1q...` or `bc1p...`).
 *
 * Enforces lowercase `bc1` prefix because `Address(NETWORK).decode` also accepts
 * all-uppercase bech32 (`BC1Q...`), whereas KV/D1 keys and API contracts expect
 * canonical lowercase.
 */
export function isNativeSegwitBtcAddress(address: string): boolean {
  if (!address.startsWith("bc1")) return false;
  const decoded = decodeMainnetBtcAddress(address);
  return (
    decoded !== null &&
    (decoded.type === "wpkh" || decoded.type === "wsh" || decoded.type === "tr")
  );
}

/**
 * A valid lowercase Bitcoin Taproot mainnet address (`bc1p...`).
 *
 * Enforces lowercase `bc1p` prefix for canonical KV/D1 key consistency.
 */
export function isTaprootBtcAddress(address: string): boolean {
  if (!address.startsWith("bc1p")) return false;
  const decoded = decodeMainnetBtcAddress(address);
  return decoded !== null && decoded.type === "tr";
}
