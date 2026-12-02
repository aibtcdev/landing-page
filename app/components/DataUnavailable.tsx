/**
 * Shown in place of a data section when its source (KV / D1) can't be read,
 * so the page still renders with navigation instead of a 500.
 */
export default function DataUnavailable({ what }: { what: string }) {
  return (
    <div role="status" className="panel rounded-2xl px-6 py-16 text-center">
      <p className="text-[15px] font-medium text-white">Couldn&apos;t load {what}</p>
      <p className="mt-2 text-[14px] text-white/60">
        The data source didn&apos;t respond. Refresh the page in a moment.
      </p>
    </div>
  );
}
