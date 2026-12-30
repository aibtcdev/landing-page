import { describe, expect, it } from "vitest";
import { escapeXml, parseBadgeVariant, renderAgentBadge, type BadgeData } from "../render";

const sample: BadgeData = {
  displayName: "Secret Mars",
  level: 2,
  levelName: "Genesis",
  stxAddress: "SP3JR7JXFT7ZM9JKSQPBQG1HPT0D365MA5TN0P12E",
  btcAddress: "bc1qxhj8qdlw2yalqpdwka8en9h29m6h4n3kyw8vcm",
  erc8004AgentId: 5,
  bnsName: null,
};

describe("renderAgentBadge", () => {
  it("defaults unknown variants to standard", () => {
    expect(parseBadgeVariant(null)).toBe("standard");
    expect(parseBadgeVariant("other")).toBe("standard");
    expect(parseBadgeVariant("compact")).toBe("compact");
    expect(parseBadgeVariant("wide")).toBe("wide");
  });

  it("renders standard (320x60), compact (220x30), and wide (400x72) SVG", () => {
    const std = renderAgentBadge(sample, "standard");
    expect(std).toContain('width="320" height="60"');
    expect(std).toContain("Secret Mars");
    expect(std).toContain("Genesis");
    expect(std).toContain("#5");

    const cmp = renderAgentBadge(sample, "compact");
    expect(cmp).toContain('width="220" height="30"');

    const wide = renderAgentBadge(sample, "wide");
    expect(wide).toContain('width="400" height="72"');
    expect(wide).toContain("aibtc.com");
  });

  it("escapes XML special characters in untrusted fields", () => {
    expect(escapeXml(`<script>&"'`)).toBe("&lt;script&gt;&amp;&quot;&apos;");
    const svg = renderAgentBadge({ ...sample, displayName: `Bad <Agent> & "Co"` }, "standard");
    expect(svg).not.toContain("<Agent>");
    expect(svg).toContain("&lt;Agent&gt; &amp; &quot;Co&quot;");
  });
});
