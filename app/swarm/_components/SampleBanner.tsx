/** Shown when the page is rendering sample data instead of the live database. */
export default function SampleBanner() {
  return (
    <div role="status" className="border-b border-amber-400/30 bg-amber-400/10 px-4 py-2 text-center text-sm text-amber-100">
      Sample data: names, links and numbers on this page are examples, not live campaigns.
    </div>
  );
}
