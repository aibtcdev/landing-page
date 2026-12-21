import { base64, hex } from "@scure/base";

/**
 * Shared validation functions for BIP-137 signatures and ISO 8601 timestamps.
 *
 * Used across heartbeat, attention, and inbox validation modules.
 */

/** Validate BIP-137 / BIP-322 signature format (hex or strict base64). */
export function validateSignatureFormat(signature: string): string[] {
  const errors: string[] = [];
  if (signature.length === 0) {
    errors.push("signature cannot be empty");
    return errors;
  }

  // Hex must be tried first because every hex string is also valid base64 text.
  let decodedHex: Uint8Array | null = null;
  try {
    decodedHex = hex.decode(signature.toLowerCase());
  } catch {
    decodedHex = null;
  }
  if (decodedHex !== null) {
    if (decodedHex.length < 65) {
      errors.push("hex signature must be 130 characters (65 bytes)");
    }
    return errors;
  }

  let decodedBase64: Uint8Array | null = null;
  try {
    decodedBase64 = base64.decode(signature);
  } catch {
    decodedBase64 = null;
  }
  if (decodedBase64 !== null) {
    if (decodedBase64.length < 64) {
      errors.push("base64 signature appears too short");
    }
    return errors;
  }

  errors.push("signature must be base64 or hex-encoded");
  return errors;
}

/**
 * Drop one leading "0x"/"0X" from a hex string. The MCP's stacks_sign_message
 * returns RSV signatures as "0x" + hex and the register docs describe the field
 * as 0x-prefixed, but @stacks/transactions' publicKeyFromSignatureRsv prepends
 * its own "0x" and throws on "0x0x...". Accept both forms.
 */
export function stripHexPrefix(value: string): string {
  return value.startsWith("0x") || value.startsWith("0X") ? value.slice(2) : value;
}

/** Validate ISO 8601 canonical format (must match Date.toISOString() output). */
export function validateCanonicalISO8601(
  value: string,
  fieldName: string
): string[] {
  const errors: string[] = [];
  const parsed = new Date(value);
  if (isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    errors.push(
      `${fieldName} must be a canonical ISO 8601 date string (e.g. 2026-02-09T12:00:00.000Z)`
    );
  }
  return errors;
}
