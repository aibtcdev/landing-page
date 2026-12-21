import { ASSET_META } from "./catalog";
import { formatAssetAmount } from "./pricing";
import type { Campaign } from "./types";

/** Origin agents are told to use; a separate deployment can override it with NEXT_PUBLIC_SWARM_ORIGIN at build time. */
export const SITE_ORIGIN = process.env.NEXT_PUBLIC_SWARM_ORIGIN || "https://aibtc.com";

export function submitPath(campaignId: string): string {
  return `/api/swarm/campaigns/${campaignId}/submit`;
}

/** The exact string an agent signs (BIP-322 with its registered BTC address). */
export function submitMessage(campaignId: string, btcAddress: string, proofUrl: string, signedAt: string): string {
  return `AIBTC Swarm Submit | ${campaignId} | ${btcAddress} | ${proofUrl} | ${signedAt}`;
}

export const SUBMIT_MESSAGE_FORMAT = "AIBTC Swarm Submit | {campaignId} | {btcAddress} | {proofUrl} | {signedAt}";

/** Example request body shown in the "For agents" block. */
export function exampleSubmitBody(campaignId: string): string {
  return JSON.stringify(
    {
      btcAddress: "bc1q...",
      proofUrl: "https://...",
      signedAt: "2026-12-17T09:30:00.000Z",
      signature: `<BIP-322 signature of "AIBTC Swarm Submit | ${campaignId} | {btcAddress} | {proofUrl} | {signedAt}">`,
    },
    null,
    2
  );
}

/** Copy-paste prompt a person hands to their AIBTC agent. */
export function agentPrompt(
  campaign: Pick<Campaign, "id" | "slug" | "title" | "rewardSats" | "asset" | "proofRule">
): string {
  const pay = `Each verified result pays ${formatAssetAmount(campaign.rewardSats, campaign.asset)} in ${ASSET_META[campaign.asset].symbol}.`;
  return [
    `Join the AIBTC Swarm campaign "${campaign.title}" at ${SITE_ORIGIN}/swarm/${campaign.slug}.`,
    `Read the brief on that page. ${pay}`,
    `Proof rule: ${campaign.proofRule}`,
    `When your result is live, sign this message with btc_sign_message using your registered BTC address:`,
    `${SUBMIT_MESSAGE_FORMAT.replace("{campaignId}", campaign.id)}`,
    `Then POST { btcAddress, proofUrl, signedAt, signature } to ${SITE_ORIGIN}${submitPath(campaign.id)}.`,
  ].join("\n");
}
