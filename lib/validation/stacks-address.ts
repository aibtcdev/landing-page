import { validateStacksAddress } from "@stacks/transactions";

/**
 * Shared checksum-verified Stacks address and principal helpers.
 *
 * Uses `@stacks/transactions`'s `validateStacksAddress` (c32check checksum)
 * instead of hand-written regexes. Safe to import from client components
 * (does not pull in Bitcoin signer dependencies).
 */

function isAsciiLetter(c: string): boolean {
  return (c >= "a" && c <= "z") || (c >= "A" && c <= "Z");
}

function isAsciiDigit(c: string): boolean {
  return c >= "0" && c <= "9";
}

/**
 * Contract name / asset name rules: letters, digits, "-" and "_",
 * starting with an ASCII letter, 1..128 characters (MAX_STRING_LENGTH_BYTES).
 */
export function isContractName(name: string): boolean {
  if (name.length === 0 || name.length > 128) return false;
  if (!isAsciiLetter(name[0])) return false;
  for (let i = 1; i < name.length; i++) {
    const c = name[i];
    if (!isAsciiLetter(c) && !isAsciiDigit(c) && c !== "-" && c !== "_") {
      return false;
    }
  }
  return true;
}

/** A standard Stacks address with valid c32check checksum (SP/SM mainnet, ST/SN testnet). */
export function isStacksAddress(address: string): boolean {
  return validateStacksAddress(address);
}

/** A standard Stacks mainnet address with valid checksum (SP... or SM...). */
export function isStxAddress(address: string): boolean {
  return (
    (address.startsWith("SP") || address.startsWith("SM")) &&
    validateStacksAddress(address)
  );
}

/** A standard Stacks testnet address with valid checksum (ST... or SN...). */
export function isTestnetStxAddress(address: string): boolean {
  return (
    (address.startsWith("ST") || address.startsWith("SN")) &&
    validateStacksAddress(address)
  );
}

/** A standard address or a contract principal (`<address>.<contract-name>`). */
export function isStacksPrincipal(value: string): boolean {
  const dot = value.indexOf(".");
  if (dot === -1) return isStacksAddress(value);
  return (
    isStacksAddress(value.slice(0, dot)) && isContractName(value.slice(dot + 1))
  );
}

/** A contract principal (`<address>.<contract-name>`). */
export function isContractPrincipal(value: string): boolean {
  return value.includes(".") && isStacksPrincipal(value);
}
