/**
 * bip137KeyAddresses + signerAddressCandidates (#1166, #1173 review): a registered
 * agent is found by its signing key whatever BIP-137 header its wallet used.
 */
import { describe, it, expect } from "vitest";
import { bip137KeyAddresses, verifyBitcoinSignature } from "@/lib/bitcoin-verify";
import { signerAddressCandidates } from "../signer-addresses";
import { buildSenderAuthMessage } from "../constants";
import { BIP137_HEADER, SIGNER_KEY_ADDRESSES, signBip137 } from "./bip137-fixture";

const CONTENT = "gm, paid via txid recovery";
const AUTH_MESSAGE = buildSenderAuthMessage(CONTENT);
const ALL_THREE = [
  SIGNER_KEY_ADDRESSES.p2wpkh,
  SIGNER_KEY_ADDRESSES.p2pkh,
  SIGNER_KEY_ADDRESSES.p2shP2wpkh,
];

describe("bip137KeyAddresses", () => {
  it.each(Object.entries(BIP137_HEADER))(
    "%s header: verification names one type, the helper returns the key's three addresses",
    (type, header) => {
      const signature = signBip137(AUTH_MESSAGE, header);
      const verified = verifyBitcoinSignature(signature, AUTH_MESSAGE);
      expect(verified.valid).toBe(true);
      expect(verified.address).toBe(SIGNER_KEY_ADDRESSES[type as keyof typeof SIGNER_KEY_ADDRESSES]);
      expect(bip137KeyAddresses(signature, AUTH_MESSAGE)).toEqual(ALL_THREE);
    }
  );

  it("returns [] for a non-BIP-137 signature or input that does not decode", () => {
    expect(bip137KeyAddresses("AkcwRAIgbm90IGEgcmVhbCBzaWduYXR1cmU=", AUTH_MESSAGE)).toEqual([]);
    expect(bip137KeyAddresses("", AUTH_MESSAGE)).toEqual([]);
  });
});

describe("signerAddressCandidates", () => {
  it("P2PKH header (27-34): the raw 1... address first, then the key's bc1q and 3... addresses", () => {
    const candidates = signerAddressCandidates({
      senderBtcAddress: SIGNER_KEY_ADDRESSES.p2pkh,
      senderSignature: signBip137(AUTH_MESSAGE, BIP137_HEADER.p2pkh),
      content: CONTENT,
    });
    expect(candidates).toEqual([
      SIGNER_KEY_ADDRESSES.p2pkh,
      SIGNER_KEY_ADDRESSES.p2wpkh,
      SIGNER_KEY_ADDRESSES.p2shP2wpkh,
    ]);
  });

  it("P2SH-P2WPKH header (35-38): includes the key's bc1q address", () => {
    const candidates = signerAddressCandidates({
      senderBtcAddress: SIGNER_KEY_ADDRESSES.p2shP2wpkh,
      senderSignature: signBip137(AUTH_MESSAGE, BIP137_HEADER.p2shP2wpkh),
      content: CONTENT,
    });
    expect(candidates[0]).toBe(SIGNER_KEY_ADDRESSES.p2shP2wpkh);
    expect(candidates).toContain(SIGNER_KEY_ADDRESSES.p2wpkh);
  });

  it("adds nothing when the stored signature did not produce senderBtcAddress", () => {
    const other = "1BoatSLRHtKNngkdXEeobR76b53LETtpyT";
    expect(
      signerAddressCandidates({
        senderBtcAddress: other,
        senderSignature: signBip137(AUTH_MESSAGE, BIP137_HEADER.p2pkh),
        content: CONTENT,
      })
    ).toEqual([other]);
  });

  it("adds nothing when the content is not what was signed", () => {
    expect(
      signerAddressCandidates({
        senderBtcAddress: SIGNER_KEY_ADDRESSES.p2pkh,
        senderSignature: signBip137(AUTH_MESSAGE, BIP137_HEADER.p2pkh),
        content: "different content",
      })
    ).toEqual([SIGNER_KEY_ADDRESSES.p2pkh]);
  });

  it("raw address only without a signature; [] without a senderBtcAddress", () => {
    expect(
      signerAddressCandidates({ senderBtcAddress: SIGNER_KEY_ADDRESSES.p2pkh, content: CONTENT })
    ).toEqual([SIGNER_KEY_ADDRESSES.p2pkh]);
    expect(signerAddressCandidates({ content: CONTENT })).toEqual([]);
  });
});
