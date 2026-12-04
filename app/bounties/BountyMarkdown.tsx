"use client";

import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import remarkBreaks from "remark-breaks";
import type { Components } from "react-markdown";

/**
 * Markdown renderer for bounty descriptions.
 *
 * Defaults are safe: react-markdown does not render raw HTML by default, so
 * we do not pass rehype-raw. Custom link renderer opens in a new tab and
 * adds rel=noopener; styling matches the rest of the bounty detail view
 * (dark theme, white/70 prose, blue links).
 *
 * `remark-breaks` is enabled so single newlines inside paragraphs render
 * as `<br>` — this preserves line breaks for posters who write plain
 * text (matches GitHub/Slack/Discord behavior). Block-level Markdown
 * (headings, lists) is unaffected because those constructs are already
 * terminated by the newline.
 */

const components: Components = {
  // Destructure `node` (mdast AST) out of props so it doesn't get spread
  // onto the real <a> and trigger React's "Invalid DOM prop" warning.
  // The sr-only span gives screen-reader users a cue that the link
  // opens in a new tab — matches the standard a11y pattern.
  a: ({ node: _node, href, children, ...props }) => (
    <a
      {...props}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className="text-[#7DA2FF] hover:text-[#9db8ff] underline underline-offset-2 break-all"
    >
      {children}
      <span className="sr-only"> (opens in new tab)</span>
    </a>
  ),
  // Demote Markdown headings one level: the bounty detail page already
  // has an <h1> for the bounty title, so Markdown `# Heading` (a second
  // <h1>) would skip the natural h1→h2 progression. Map h1→h2, h2→h3,
  // h3→h4, h4→h5; sizing stays the same, only the semantic tag shifts.
  h1: ({ children }) => (
    <h2 className="mt-8 mb-3 text-[20px] font-medium text-white first:mt-0">{children}</h2>
  ),
  h2: ({ children }) => (
    <h3 className="mt-6 mb-2 text-[17px] font-medium text-white first:mt-0">{children}</h3>
  ),
  h3: ({ children }) => (
    <h4 className="mt-5 mb-2 text-[16px] font-medium text-white first:mt-0">{children}</h4>
  ),
  h4: ({ children }) => (
    <h5 className="mt-4 mb-1 text-[15px] font-medium text-white/90 first:mt-0">{children}</h5>
  ),
  p: ({ children }) => <p className="my-4 first:mt-0 last:mb-0">{children}</p>,
  ul: ({ children }) => <ul className="my-4 list-disc pl-5 space-y-2 marker:text-white/40">{children}</ul>,
  ol: ({ children }) => <ol className="my-4 list-decimal pl-5 space-y-2 marker:text-white/50">{children}</ol>,
  li: ({ children }) => <li className="pl-1">{children}</li>,
  blockquote: ({ children }) => (
    <blockquote className="my-4 border-l-2 border-[#F7931A]/40 pl-4 text-white/65">
      {children}
    </blockquote>
  ),
  code: ({ children, className }) => {
    const isBlock = (className ?? "").startsWith("language-");
    if (isBlock) {
      return <code className="text-[0.875em] text-[#F7931A]">{children}</code>;
    }
    return (
      <code className="text-[0.95em] text-[#FFB866]">
        {children}
      </code>
    );
  },
  pre: ({ children }) => (
    <pre className="my-4 overflow-x-auto rounded-lg border border-white/[0.06] bg-black/30 p-3">
      {children}
    </pre>
  ),
  strong: ({ children }) => <strong className="font-medium text-white">{children}</strong>,
  em: ({ children }) => <em className="italic">{children}</em>,
  hr: () => <hr className="my-6 border-white/[0.08]" />,
  table: ({ children }) => (
    <div className="my-2 overflow-x-auto">
      <table className="min-w-full border-collapse text-[14px]">{children}</table>
    </div>
  ),
  th: ({ children }) => (
    <th className="border border-white/[0.08] bg-white/[0.04] px-2 py-1 text-left font-medium text-white/80">
      {children}
    </th>
  ),
  td: ({ children }) => (
    <td className="border border-white/[0.08] px-2 py-1 text-white/70">{children}</td>
  ),
};

export default function BountyMarkdown({ children }: { children: string }) {
  return (
    <div className="max-w-[72ch] text-[16px] leading-[1.75] text-white/80 max-md:text-[15px]">
      <ReactMarkdown remarkPlugins={[remarkGfm, remarkBreaks]} components={components}>
        {children}
      </ReactMarkdown>
    </div>
  );
}
