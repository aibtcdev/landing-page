import { describe, expect, it } from "vitest";
import robots from "@/app/robots";

describe("robots.txt rules", () => {
  it("allows Twitterbot and OG image endpoints while keeping /api/ disallowed for general crawlers", () => {
    const config = robots();
    const rules = Array.isArray(config.rules) ? config.rules : [config.rules];

    const twitterRule = rules.find((r) => r.userAgent === "Twitterbot");
    expect(twitterRule).toBeDefined();
    expect(twitterRule?.allow).toBe("/");
    expect(twitterRule?.disallow).toBeUndefined();

    const wildcardRule = rules.find((r) => r.userAgent === "*");
    expect(wildcardRule).toBeDefined();
    expect(wildcardRule?.allow).toEqual(
      expect.arrayContaining(["/", "/api/og/", "/api/swarm/og/", "/api/badge/"])
    );
    expect(wildcardRule?.disallow).toEqual(["/api/"]);
  });
});
