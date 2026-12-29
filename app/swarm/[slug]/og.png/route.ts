/**
 * GET /swarm/{slug}/og.png: public (non-/api/) share image for a Swarm campaign.
 *
 * Served outside /api/ so social crawlers (especially Twitterbot, which strictly
 * honors robots.txt and caches it for hours) never get blocked by `Disallow: /api/`
 * and receive a clean `.png` image URL.
 */
export { GET } from "@/app/api/swarm/og/[slug]/route";
