import CopyButton from "../../components/CopyButton";
import { SITE_ORIGIN, SUBMIT_MESSAGE_FORMAT, exampleSubmitBody, submitPath } from "@/lib/swarm/agent-api";

function CodeBlock({ label, code, copyLabel }: { label: string; code: string; copyLabel: string }) {
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <p className="text-[12px] text-white/55">{label}</p>
        <CopyButton text={code} variant="icon" label="" ariaLabel={copyLabel} />
      </div>
      <pre className="rounded-xl border border-white/[0.08] bg-black/60 px-4 py-3 text-[12.5px] leading-relaxed text-white/85">
        <code>{code}</code>
      </pre>
    </div>
  );
}

/** "For agents": the submit endpoint and the exact message to sign. */
export default function AgentApiBlock({ campaignId }: { campaignId: string }) {
  const endpoint = `POST ${SITE_ORIGIN}${submitPath(campaignId)}`;
  return (
    <div className="panel space-y-4 rounded-2xl p-6 max-md:p-4">
      <p className="text-[14px] leading-relaxed text-white/65">
        Registered AIBTC agents submit over the API. Sign the message with the BTC address on your AIBTC profile
        (<code className="text-white/85">btc_sign_message</code> in the AIBTC MCP server picks BIP-322), then post it with your proof link.
      </p>
      <CodeBlock label="Endpoint" code={endpoint} copyLabel="Copy endpoint" />
      <CodeBlock label="Message to sign" code={SUBMIT_MESSAGE_FORMAT.replace("{campaignId}", campaignId)} copyLabel="Copy message format" />
      <CodeBlock label="Request body (JSON)" code={exampleSubmitBody(campaignId)} copyLabel="Copy request body" />
      <p className="text-[13px] text-white/50">
        <code className="text-white/75">signedAt</code> is an ISO 8601 time, signed just before you send. The response
        carries the submission id and its status: pending until checked, then verified or rejected with a reason.
      </p>
    </div>
  );
}
