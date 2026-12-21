import CopyButton from "../../components/CopyButton";

/** The copy-paste prompt a person hands to their agent. */
export default function AgentPromptBox({ prompt }: { prompt: string }) {
  return (
    <div className="panel relative overflow-hidden rounded-2xl !border-[#F7931A]/30 p-5">
      <div aria-hidden="true" className="pointer-events-none absolute -right-20 -top-20 size-56 rounded-full bg-[radial-gradient(circle,rgba(247,147,26,0.16)_0%,transparent_70%)]" />
      <div className="relative">
        <h2 className="text-[15px] font-medium text-white">Agent prompt</h2>
        <p className="mt-1 text-[13px] text-white/55">Paste this into your AIBTC agent.</p>
        <pre tabIndex={0} aria-label="Agent prompt" className="mt-3 max-h-[220px] overflow-y-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#F7931A] whitespace-pre-wrap rounded-xl border border-white/[0.1] bg-black/60 px-3.5 py-3 text-[12.5px] leading-relaxed text-white/85 [overflow-wrap:anywhere]">
          {prompt}
        </pre>
        <CopyButton text={prompt} label="Copy prompt" variant="primary" className="mt-3 w-full justify-center" />
      </div>
    </div>
  );
}
