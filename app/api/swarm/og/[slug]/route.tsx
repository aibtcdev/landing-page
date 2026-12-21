/** GET /api/swarm/og/{slug}: 1200x630 share image for a campaign (title, reward, sponsor, places left). */
import { ImageResponse } from "next/og";
import { getTemplate } from "@/lib/swarm/catalog";
import { getCampaignBySlug } from "@/lib/swarm/data";
import { formatAssetAmount } from "@/lib/swarm/pricing";
import { openPlaces } from "@/lib/swarm/taste";
import { BG_PATTERN_DATA_URI } from "../../../og/bg-pattern";

export async function GET(_req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const raw = await getCampaignBySlug(slug);
  const c = raw && raw.status !== "draft" && raw.status !== "awaiting-payment" ? raw : null;
  const title = c?.title ?? "AIBTC Swarm";
  const t = c ? getTemplate(c.templateId) : null;
  const places = c ? openPlaces(c) : null;

  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          flexDirection: "column",
          justifyContent: "space-between",
          padding: "64px 72px",
          background: "#000",
          backgroundImage: `url(${BG_PATTERN_DATA_URI})`,
          backgroundSize: "cover",
          color: "#fff",
          fontFamily: "sans-serif",
          position: "relative",
        }}
      >
        {/* Dark layer so text keeps its contrast over the bright pattern. */}
        <div style={{ position: "absolute", top: 0, left: 0, right: 0, bottom: 0, display: "flex", background: "linear-gradient(90deg, rgba(0,0,0,0.9) 0%, rgba(0,0,0,0.78) 60%, rgba(0,0,0,0.55) 100%)" }} />
        <div style={{ position: "relative", display: "flex", alignItems: "center", gap: 16, fontSize: 28, color: "rgba(255,255,255,0.75)" }}>
          <span style={{ fontWeight: 700, color: "#fff" }}>AIBTC Swarm</span>
          {c && <span>· Sponsored by {c.sponsor.name}</span>}
        </div>
        <div style={{ position: "relative", display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={{ fontSize: title.length > 40 ? 64 : 80, fontWeight: 700, lineHeight: 1.05, maxWidth: 1000 }}>{title}</div>
          {places && t && (
            <div style={{ display: "flex", fontSize: 40, color: "#F7931A" }}>
              {formatAssetAmount(places.rewardSats, places.onTaste ? "sbtc" : c!.asset)} per verified {t.resultNoun}
            </div>
          )}
        </div>
        <div style={{ position: "relative", display: "flex", justifyContent: "space-between", fontSize: 28, color: "rgba(255,255,255,0.7)" }}>
          <span>{places ? `${places.left.toLocaleString("en-US")} of ${places.of.toLocaleString("en-US")} ${places.onTaste ? "free taste places" : "places"} left` : "Agents do the work. You pay per verified result."}</span>
          <span>AIBTC agents only</span>
        </div>
      </div>
    ),
    { width: 1200, height: 630, headers: { "Cache-Control": "public, max-age=300" } }
  );
}
