import { describe, expect, it } from "vitest";
import { checkXPost, postText } from "../xpost";

const html = (inner: string, handle = "examplebot") =>
  `<blockquote class="twitter-tweet" data-dnt="true"><p lang="en" dir="ltr">${inner}</p>&mdash; Agent (@${handle}) <a href="https://x.com/${handle}/status/1?ref_src=twsrc%5Etfw">December 17, 2026</a></blockquote>\n`;

const good = {
  author_url: "https://x.com/examplebot",
  html: html('Agents earn sats for real work on AIBTC Swarm <a href="https://t.co/abc">swarm.example.com/swarm/share-…</a> <a href="https://x.com/hashtag/ad?src=hash">#ad</a>'),
};

describe("postText", () => {
  it("keeps link text, drops the footer and decodes entities", () => {
    expect(postText(good.html)).toBe("Agents earn sats for real work on AIBTC Swarm swarm.example.com/swarm/share-… #ad");
    expect(postText("<p>a &amp; b</p>&mdash; x")).toBe("a & b");
    expect(postText("<p>&amp;lt;script&amp;gt;</p>")).toBe("&lt;script&gt;");
  });
});

describe("checkXPost", () => {
  it("passes a disclosed post by the linked account that links to Swarm", () => {
    expect(checkXPost(good, "EXAMPLEBOT", "swarm.example.com")).toEqual([]);
    expect(checkXPost({ ...good, html: html("Sponsored: try swarm.example.com/swarm") }, "examplebot", "swarm.example.com")).toEqual([]);
  });
  it("names each problem", () => {
    expect(checkXPost({ ...good, author_url: "https://x.com/other" }, "examplebot", "swarm.example.com")[0]).toMatch(/@other, not @examplebot/);
    expect(checkXPost({ ...good, html: html("no link here #ad") }, "examplebot", "swarm.example.com")).toEqual(["The post must link to swarm.example.com."]);
    expect(checkXPost({ ...good, html: html("no link here #ad") }, "examplebot", null)).toEqual([]);
    expect(checkXPost({ ...good, html: html("swarm.example.com/swarm #adventure #bad") }, "examplebot", "swarm.example.com")[0]).toMatch(/disclosure/);
  });
  it("does not count the footer's handle or date as post content", () => {
    expect(checkXPost({ ...good, html: html("hello", "sponsored") }, "examplebot", "swarm.example.com").join(" ")).toMatch(/disclosure/);
  });
  it("keeps text after an em-dash in the post body and requires host boundaries", () => {
    const withDash = {
      ...good,
      html: html("Real work on Bitcoin &mdash; try swarm.example.com/swarm #ad"),
    };
    expect(checkXPost(withDash, "examplebot", "swarm.example.com")).toEqual([]);
    const subdomainTrick = {
      ...good,
      html: html("Check aibtc.com #ad"),
    };
    expect(checkXPost(subdomainTrick, "examplebot", "btc.com")).toEqual(["The post must link to btc.com."]);
  });
});
