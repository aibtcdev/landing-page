import { verifyStacksMessageSignature } from "@/lib/stacks-signature";
import { isStxAddress, isTestnetStxAddress } from "@/lib/validation/stacks-address";

/** Maximum age / clock skew for a swarm launch signature (10 minutes). */
const MAX_SIGNATURE_AGE_MS = 10 * 60 * 1000;

/**
 * Deterministic off-chain message signed by the sponsor's Stacks wallet
 * (via `stx_signMessage` — free, 0 gas) to prove ownership before creating a swarm.
 */
export function createSwarmMessage(creatorAddress: string, title: string, signedAt: string): string {
  return `AIBTC Swarm Launch | ${creatorAddress.trim()} | ${title.trim()} | ${signedAt.trim()}`;
}

export function isStacksAddress(address: string): boolean {
  return isStxAddress(address.trim());
}

export function verifySwarmLaunchSignature(params: {
  creatorAddress: string;
  creatorSignature: string;
  signedAt: string;
  title: string;
  now?: number;
}): { ok: true; address: string } | { ok: false; error: string } {
  const address = params.creatorAddress.trim();
  const signature = params.creatorSignature.trim();
  const signedAt = params.signedAt.trim();

  if (!address || !signature || !signedAt) {
    return { ok: false, error: "Connect your Stacks wallet and sign the free launch message to create a swarm." };
  }
  if (isTestnetStxAddress(address)) {
    return { ok: false, error: "Please switch your Stacks wallet to Mainnet to launch a swarm." };
  }
  if (!isStacksAddress(address)) {
    return { ok: false, error: "Invalid Stacks wallet address." };
  }

  const ts = Date.parse(signedAt);
  if (Number.isNaN(ts)) {
    return { ok: false, error: "Invalid signature timestamp." };
  }
  const now = params.now ?? Date.now();
  if (Math.abs(now - ts) > MAX_SIGNATURE_AGE_MS) {
    return { ok: false, error: "Signature expired. Please sign again to create your swarm." };
  }

  const message = createSwarmMessage(address, params.title, signedAt);
  let check: ReturnType<typeof verifyStacksMessageSignature>;
  try {
    check = verifyStacksMessageSignature(signature, message);
  } catch {
    return { ok: false, error: "Invalid wallet signature." };
  }
  if (!check.valid || check.address !== address) {
    return { ok: false, error: "Wallet signature did not match your connected Stacks address." };
  }

  return { ok: true, address };
}
