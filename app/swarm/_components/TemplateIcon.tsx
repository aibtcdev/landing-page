import type { TemplateId } from "@/lib/swarm/types";

const PATHS: Record<TemplateId, string> = {
  // speech bubble
  share: "M7 8h10M7 12h6m-9 8l3.2-3.2A2 2 0 018.6 16H19a2 2 0 002-2V6a2 2 0 00-2-2H5a2 2 0 00-2 2v12.6c0 .9 1 1.3 1.6.7z",
  // document
  research: "M9 12h6m-6 4h6M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8l-5-5zm0 0v5h5",
  // magnifier
  find: "M21 21l-4.3-4.3M10.5 18a7.5 7.5 0 100-15 7.5 7.5 0 000 15z",
  // merge
  build: "M6 3v12m0 0a3 3 0 100 6 3 3 0 000-6zm12-6a3 3 0 100-6 3 3 0 000 6zm0 0c0 5-6 4-12 9",
};

export default function TemplateIcon({ id, className = "size-5" }: { id: TemplateId; className?: string }) {
  return (
    <svg aria-hidden="true" className={className} fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.6">
      <path strokeLinecap="round" strokeLinejoin="round" d={PATHS[id]} />
    </svg>
  );
}
