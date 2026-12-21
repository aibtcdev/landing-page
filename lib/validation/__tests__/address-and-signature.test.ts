import { describe, expect, it } from "vitest";
import { base64, hex } from "@scure/base";
import {
  isBtcMainnetAddress,
  isContractPrincipal,
  isNativeSegwitBtcAddress,
  isStacksAddress,
  isStacksPrincipal,
  isStxAddress,
  isTaprootBtcAddress,
  isTestnetStxAddress,
} from "../address";
import { stripHexPrefix, validateSignatureFormat } from "../signature";
import { decodeSignatureBytes } from "@/lib/bitcoin-verify";
import { validateLink } from "@/lib/swarm/validate";

const VALID_SP = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE1";
const VALID_SM = "SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4";
const VALID_ST = "ST1PQHQKV0RJXZFY1DGX8MNSNYVE3VGZJSRTPGZGM";
const BAD_SP = "SP20GPDS5RYB2DV03KG4W08EG6HD11KYPK6FQJE2";

const VALID_BC1Q = "bc1qq9vpsra2cjmuvlx623ltsnw04cfxl2xevuahw3";
const BAD_BC1Q = "bc1qq9vpsra2cjmuvlx623ltsnw04cfxl2xevuahw4";
const VALID_BC1P = "bc1p5cyxnuxmeuwuvkwfem96lqzszd02n6xdcjrs20cac6yqjjwudpxqkedrcr";
const VALID_P2PKH = "1A1zP1eP5QGefi2DMPTfTL5SLmv7DivfNa";
const VALID_P2SH = "3J98t1WpEZ73CNmQviecrnyiWrnqRhWNLy";
const TESTNET_TB1Q = "tb1qw508d6qejxtdg4y5r3zarvary0c5xw7kxpjzsx";

describe("Stacks address and principal validation", () => {
  it("validates checksums for mainnet and testnet addresses", () => {
    expect(isStacksAddress(VALID_SP)).toBe(true);
    expect(isStacksAddress(VALID_SM)).toBe(true);
    expect(isStacksAddress(VALID_ST)).toBe(true);
    expect(isStacksAddress(BAD_SP)).toBe(false);

    expect(isStxAddress(VALID_SP)).toBe(true);
    expect(isStxAddress(VALID_SM)).toBe(true);
    expect(isStxAddress(VALID_ST)).toBe(false);
    expect(isStxAddress(BAD_SP)).toBe(false);

    expect(isTestnetStxAddress(VALID_ST)).toBe(true);
    expect(isTestnetStxAddress(VALID_SP)).toBe(false);
  });

  it("validates contract principals including underscores and names over 40 chars", () => {
    expect(isStacksPrincipal(VALID_SP)).toBe(true);
    expect(isStacksPrincipal(`${VALID_SP}.my_contract`)).toBe(true);
    expect(isStacksPrincipal(`${VALID_SP}.${"a".repeat(60)}`)).toBe(true);
    expect(isContractPrincipal(`${VALID_SP}.my_contract`)).toBe(true);
    expect(isContractPrincipal(VALID_SP)).toBe(false);

    expect(isStacksPrincipal(`${VALID_SP}.bad/name`)).toBe(false);
    expect(isStacksPrincipal(`${VALID_SP}.1starts-with-digit`)).toBe(false);
    expect(isStacksPrincipal(`${VALID_SP}.${"a".repeat(129)}`)).toBe(false);
    expect(isStacksPrincipal(`${BAD_SP}.valid-name`)).toBe(false);
  });
});

describe("Bitcoin address validation", () => {
  it("validates mainnet addresses with checksums and rejects testnet", () => {
    expect(isBtcMainnetAddress(VALID_BC1Q)).toBe(true);
    expect(isBtcMainnetAddress(VALID_BC1P)).toBe(true);
    expect(isBtcMainnetAddress(VALID_P2PKH)).toBe(true);
    expect(isBtcMainnetAddress(VALID_P2SH)).toBe(true);
    expect(isBtcMainnetAddress(BAD_BC1Q)).toBe(false);
    expect(isBtcMainnetAddress(TESTNET_TB1Q)).toBe(false);
  });

  it("enforces lowercase bc1/bc1p prefixes for native segwit and taproot helpers", () => {
    expect(isNativeSegwitBtcAddress(VALID_BC1Q)).toBe(true);
    expect(isNativeSegwitBtcAddress(VALID_BC1P)).toBe(true);
    expect(isNativeSegwitBtcAddress(VALID_BC1Q.toUpperCase())).toBe(false);
    expect(isNativeSegwitBtcAddress(VALID_P2PKH)).toBe(false);
    expect(isNativeSegwitBtcAddress(BAD_BC1Q)).toBe(false);

    expect(isTaprootBtcAddress(VALID_BC1P)).toBe(true);
    expect(isTaprootBtcAddress(VALID_BC1P.toUpperCase())).toBe(false);
    expect(isTaprootBtcAddress(VALID_BC1Q)).toBe(false);
  });
});

describe("Signature decoding and format validation", () => {
  it("decodes hex before base64 so hex signatures are not misread", () => {
    const raw = new Uint8Array(65).fill(0xab);
    const asHex = hex.encode(raw);
    const asBase64 = base64.encode(raw);
    expect(decodeSignatureBytes(asHex)).toEqual(raw);
    expect(decodeSignatureBytes(asHex.toUpperCase())).toEqual(raw);
    expect(decodeSignatureBytes(asBase64)).toEqual(raw);
  });

  it("throws on empty or invalid signature strings", () => {
    expect(() => decodeSignatureBytes("")).toThrow("signature must be hex or base64");
    expect(() => decodeSignatureBytes("!!!not-valid!!!")).toThrow("signature must be hex or base64");
  });

  it("validates BIP-137 and BIP-322 hex and strict base64 signatures", () => {
    expect(validateSignatureFormat("ab".repeat(65))).toEqual([]);
    expect(validateSignatureFormat("ab".repeat(90))).toEqual([]);
    expect(validateSignatureFormat(base64.encode(new Uint8Array(65)))).toEqual([]);
    expect(validateSignatureFormat(base64.encode(new Uint8Array(107)))).toEqual([]);

    expect(validateSignatureFormat("")).toEqual(["signature cannot be empty"]);
    expect(validateSignatureFormat("ab".repeat(32))).toEqual([
      "hex signature must be 130 characters (65 bytes)",
    ]);
    expect(validateSignatureFormat(base64.encode(new Uint8Array(10)))).toEqual([
      "base64 signature appears too short",
    ]);
    expect(validateSignatureFormat("not-valid-!@#")).toEqual([
      "signature must be base64 or hex-encoded",
    ]);
  });

  it("strips a single leading 0x/0X prefix", () => {
    expect(stripHexPrefix("0xabcd")).toBe("abcd");
    expect(stripHexPrefix("0Xabcd")).toBe("abcd");
    expect(stripHexPrefix("0x0xabcd")).toBe("0xabcd");
    expect(stripHexPrefix("abcd")).toBe("abcd");
  });
});

describe("validateLink", () => {
  it("accepts empty or valid https URLs", () => {
    expect(validateLink("")).toBeUndefined();
    expect(validateLink("https://aibtc.com")).toBeUndefined();
    expect(validateLink("https://example.org/path?a=1#frag")).toBeUndefined();
  });

  it("rejects non-https, invalid hostnames, whitespace, and oversized URLs", () => {
    expect(validateLink("http://aibtc.com")).toBeDefined();
    expect(validateLink("https://localhost")).toBeDefined();
    expect(validateLink("https://aibtc.com/with space")).toBeDefined();
    expect(validateLink("not a url")).toBeDefined();
    expect(validateLink(`https://a.com/${"x".repeat(200)}`)).toBeDefined();
  });
});
