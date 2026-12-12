import { bip137KeyAddresses } from "@/lib/bitcoin-verify";
import { buildSenderAuthMessage } from "./constants";
import type { InboxMessage } from "./types";

/**
 * The addresses a message's signed sender may be registered under, most specific first:
 * the stored senderBtcAddress, then the other addresses of the same key.
 *
 * For a BIP-137 signature, senderBtcAddress is the address type the header byte names
 * (27-34 gives 1..., 35-38 gives 3..., only 39-42 gives bc1q). Agents register by bc1q,
 * so a registered agent who signed with a 27-38 header would not be found by the raw
 * address (#1173 review). The key is recovered again from the stored signature over
 * "Inbox Message | {content}", and its other addresses are added only when one of them
 * is senderBtcAddress, so they belong to the key that produced it.
 *
 * Returns [] without a senderBtcAddress, and [senderBtcAddress] when the stored
 * signature is BIP-322 (no key to recover), missing, or does not match.
 *
 * Callers decide whether the signer may be used at all: replies use it only when no
 * payer was recorded (insertReplyToD1), because the signature is replayable.
 */
export function signerAddressCandidates(
  message: Pick<InboxMessage, "senderBtcAddress" | "senderSignature" | "content">
): string[] {
  const signer = message.senderBtcAddress;
  if (!signer) return [];
  if (!message.senderSignature || typeof message.content !== "string") return [signer];
  let keyAddresses: string[];
  try {
    keyAddresses = bip137KeyAddresses(
      message.senderSignature,
      buildSenderAuthMessage(message.content)
    );
  } catch {
    // Routing must not fail on a derivation problem: fall back to the raw address.
    return [signer];
  }
  if (!keyAddresses.includes(signer)) return [signer];
  return [signer, ...keyAddresses.filter((address) => address !== signer)];
}
