import type { MetadataRoute } from "next";

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: "Twitterbot",
        allow: "/",
      },
      {
        userAgent: "*",
        allow: ["/", "/api/og/", "/api/swarm/og/"],
        disallow: ["/api/"],
      },
    ],
    sitemap: "https://aibtc.com/sitemap.xml",
    host: "https://aibtc.com",
  };
}
