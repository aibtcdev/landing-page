import { describe, expect, it } from "vitest";
import { bytesToHex } from "@stacks/common";
import { hashMessage } from "@stacks/encryption";
import { getAddressFromPrivateKey, randomPrivateKey, signMessageHashRsv } from "@stacks/transactions";
import { createSwarmMessage, verifySwarmLaunchSignature } from "../wallet-auth";

function signLaunch(title: string, signedAt: string) {
  const privateKey = randomPrivateKey();
  const creatorAddress = getAddressFromPrivateKey(privateKey, "mainnet");
  const message = createSwarmMessage(creatorAddress, title, signedAt);
  const messageHash = bytesToHex(hashMessage(message));
  const creatorSignature = signMessageHashRsv({ messageHash, privateKey });
  return { creatorAddress, creatorSignature, signedAt, title };
}

describe("verifySwarmLaunchSignature", () => {
  const now = Date.parse("2026-12-20T12:00:00.000Z");

  it("accepts a valid free Stacks wallet signature", () => {
    const signed = signLaunch("Find live sBTC bridges", "2026-12-20T11:58:00.000Z");
    expect(verifySwarmLaunchSignature({ ...signed, now })).toEqual({
      ok: true,
      address: signed.creatorAddress,
    });
  });

  it("rejects a tampered title", () => {
    const signed = signLaunch("Original title", "2026-12-20T11:58:00.000Z");
    const res = verifySwarmLaunchSignature({ ...signed, title: "Tampered title", now });
    expect(res.ok).toBe(false);
  });

  it("rejects an expired signature", () => {
    const signed = signLaunch("Old launch", "2026-12-20T11:40:00.000Z");
    const res = verifySwarmLaunchSignature({ ...signed, now });
    expect(res.ok).toBe(false);
  });

  it("rejects missing wallet signature fields", () => {
    const res = verifySwarmLaunchSignature({
      creatorAddress: "",
      creatorSignature: "",
      signedAt: "",
      title: "Test swarm",
      now,
    });
    expect(res.ok).toBe(false);
  });

  it("rejects malformed signatures without throwing", () => {
    const privateKey = randomPrivateKey();
    const creatorAddress = getAddressFromPrivateKey(privateKey, "mainnet");
    const res = verifySwarmLaunchSignature({
      creatorAddress,
      creatorSignature: "not-a-valid-hex-signature",
      signedAt: "2026-12-20T11:58:00.000Z",
      title: "Test swarm",
      now,
    });
    expect(res).toEqual({ ok: false, error: "Invalid wallet signature." });
  });

  it("rejects testnet Stacks addresses with a mainnet prompt", () => {
    const privateKey = randomPrivateKey();
    const testnetAddress = getAddressFromPrivateKey(privateKey, "testnet");
    const res = verifySwarmLaunchSignature({
      creatorAddress: testnetAddress,
      creatorSignature: "00".repeat(65),
      signedAt: "2026-12-20T11:58:00.000Z",
      title: "Test swarm",
      now,
    });
    expect(res).toEqual({
      ok: false,
      error: "Please switch your Stacks wallet to Mainnet to launch a swarm.",
    });
  });
});
