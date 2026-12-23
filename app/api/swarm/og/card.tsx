import { formatAssetAmount } from "@/lib/swarm/pricing";
import type { Campaign, SwarmAsset } from "@/lib/swarm/types";
import { BG_PATTERN_DATA_URI } from "../../og/bg-pattern";

export function truncateText(text: string, max: number): string {
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= max) return normalized;
  const slice = normalized.slice(0, Math.max(0, max - 1));
  const lastSpace = slice.lastIndexOf(" ");
  const cut = lastSpace > max * 0.6 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[\s,.;:!?-]+$/, "")}…`;
}

function AibtcWordmark() {
  return (
    <svg width={124} height={22} viewBox="0 0 850 150" fill="none">
      <path fill="#FFFFFF" d="M155.5,104.2H55l-18.1,22.5H6L92.1,23.3h29.4l86.2,103.5h-34.3l-17.9-22.5ZM143.4,89l-37.9-47.5h-.3l-38,47.5h76.3Z" />
      <path fill="#FFFFFF" d="M241.5,23.3h25.5v103.5h-25.5V23.3Z" />
      <path fill="#FFFFFF" d="M309,23.3h92.8c43.9,0,55,12.9,55,27s-6.3,19.3-24.5,22.2v.2c23.3,2.2,32.1,12.3,32.1,23.7,0,18.7-15.7,30.3-58,30.3h-97.3V23.3ZM405.7,66.4c20.6,0,28.5-4.6,28.5-12.7s-8.5-12.4-32.9-12.4h-66.8v25.2h71.2ZM403.6,108.8c25.8,0,36-5.3,36-14.5s-9-12.9-32.7-12.9h-72.5v27.4h69.2Z" />
      <path fill="#FFFFFF" d="M552.7,42.5h-64.3v-19.2h154.2v19.2h-64.5v84.3h-25.5V42.5Z" />
      <path fill="#FFFFFF" d="M660.9,75.2c0-30.3,29.9-53.9,87.6-53.9s81.1,24.4,81.3,41.5c0,.3,0,1.4-.2,2.4h-23v-.6c0-10.2-15.1-24.1-57.1-24.1s-62.9,14.6-62.9,34.7,16.5,34.4,63.5,34.4,57.5-11.3,57.5-23.7v-.9h23c.2.9.2,2,.2,2.2,0,19.7-22.5,41.7-81.4,41.7s-88.5-26.7-88.5-53.6Z" />
    </svg>
  );
}

function OgAssetIcon({ asset, size = 36 }: { asset: SwarmAsset; size?: number }) {
  if (asset === "sbtc") {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none">
        <g transform="translate(0.00630876,-0.00301984)">
          <path
            fill="#F7931A"
            d="m63.033,39.744c-4.274,17.143-21.637,27.576-38.782,23.301-17.138-4.274-27.571-21.638-23.295-38.78,4.272-17.145,21.635-27.579,38.775-23.305,17.144,4.274,27.576,21.64,23.302,38.784z"
          />
          <path
            fill="#FFFFFF"
            d="m46.103,27.444c0.637-4.258-2.605-6.547-7.038-8.074l1.438-5.768-3.511-0.875-1.4,5.616c-0.923-0.23-1.871-0.447-2.813-0.662l1.41-5.653-3.509-0.875-1.439,5.766c-0.764-0.174-1.514-0.346-2.242-0.527l0.004-0.018-4.842-1.209-0.934,3.75s2.605,0.597,2.55,0.634c1.422,0.355,1.679,1.296,1.636,2.042l-1.638,6.571c0.098,0.025,0.225,0.061,0.365,0.117-0.117-0.029-0.242-0.061-0.371-0.092l-2.296,9.205c-0.174,0.432-0.615,1.08-1.609,0.834,0.035,0.051-2.552-0.637-2.552-0.637l-1.743,4.019,4.569,1.139c0.85,0.213,1.683,0.436,2.503,0.646l-1.453,5.834,3.507,0.875,1.439-5.772c0.958,0.26,1.888,0.5,2.798,0.726l-1.434,5.745,3.511,0.875,1.453-5.823c5.987,1.133,10.489,0.676,12.384-4.739,1.527-4.36-0.076-6.875-3.226-8.515,2.294-0.529,4.022-2.038,4.483-5.155zm-8.022,11.249c-1.085,4.36-8.426,2.003-10.806,1.412l1.928-7.729c2.38,0.594,10.012,1.77,8.878,6.317zm1.086-11.312c-0.99,3.966-7.1,1.951-9.082,1.457l1.748-7.01c1.982,0.494,8.365,1.416,7.334,5.553z"
          />
        </g>
      </svg>
    );
  }

  if (asset === "stx") {
    return (
      <svg width={size} height={size} viewBox="0 0 64 64" fill="none">
        <circle cx="32" cy="32" r="32" fill="#FC6432" />
        <g transform="translate(13.63 12.08) scale(1.8)">
          <path
            fill="#FFFFFF"
            fillRule="evenodd"
            clipRule="evenodd"
            d="M13.7663 7.58669C13.6897 7.45517 13.7007 7.29078 13.7882 7.15926L17.4445 1.73424C17.543 1.58081 17.554 1.39449 17.4664 1.24106C17.3788 1.07666 17.2146 0.988987 17.0395 0.988987H15.6164C15.4631 0.988987 15.3099 1.0657 15.2113 1.20818L10.942 7.56477C10.8326 7.72916 10.6574 7.81684 10.4604 7.81684H9.92398C9.72693 7.81684 9.55178 7.7182 9.44231 7.56477L5.19491 1.19722C5.10734 1.05474 4.94314 0.978027 4.78988 0.978027H3.36678C3.19163 0.978027 3.01648 1.07666 2.93985 1.24106C2.85228 1.40545 2.87417 1.59177 2.96175 1.73424L6.61801 7.17022C6.70559 7.29078 6.71653 7.45517 6.63991 7.58669C6.56328 7.72916 6.43192 7.80588 6.27866 7.80588H0.684789C0.411116 7.80588 0.203125 8.02507 0.203125 8.2881V9.47174C0.203125 9.74574 0.422063 9.95397 0.684789 9.95397H19.7215C19.9951 9.95397 20.2031 9.73478 20.2031 9.47174V8.2881C20.2031 8.03603 20.017 7.83876 19.7762 7.80588C19.7543 7.80588 19.7324 7.80588 19.7105 7.80588H14.1276C13.9743 7.80588 13.832 7.72916 13.7663 7.58669ZM9.45326 14.568L5.18397 20.9246C5.09639 21.067 4.93219 21.1438 4.77893 21.1438H3.35583C3.18068 21.1438 3.01648 21.0451 2.9289 20.8917C2.84133 20.7382 2.85228 20.541 2.9508 20.3985L6.59612 14.9735C6.68369 14.842 6.69464 14.6885 6.61801 14.5461C6.54138 14.4145 6.41002 14.3269 6.25676 14.3269H0.684789C0.422063 14.3269 0.203125 14.1186 0.203125 13.8446V12.661C0.203125 12.398 0.411116 12.1788 0.684789 12.1788H19.6777C19.6777 12.1788 19.7105 12.1788 19.7215 12.1788C19.9842 12.1788 20.2031 12.387 20.2031 12.661V13.8446C20.2031 14.1077 19.9951 14.3269 19.7215 14.3269H14.1385C13.9743 14.3269 13.843 14.4036 13.7773 14.5461C13.7007 14.6885 13.7116 14.842 13.7992 14.9625L17.4555 20.3985C17.543 20.541 17.5649 20.7273 17.4773 20.8917C17.3898 21.0561 17.2256 21.1547 17.0504 21.1547H15.6273C15.4631 21.1547 15.3208 21.078 15.2332 20.9465L10.9639 14.5899C10.8545 14.4255 10.6793 14.3378 10.4823 14.3378H9.94587C9.74883 14.3378 9.57368 14.4365 9.46421 14.5899L9.45326 14.568Z"
          />
        </g>
      </svg>
    );
  }

  return (
    <svg width={size} height={size} viewBox="0 0 64 64" fill="none">
      <circle cx="32" cy="32" r="32" fill="#2775CA" />
      <path d="M24.2 14.3A19.2 19.2 0 0 0 24.2 49.7" stroke="#FFFFFF" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M39.8 14.3A19.2 19.2 0 0 1 39.8 49.7" stroke="#FFFFFF" strokeWidth="3.2" strokeLinecap="round" />
      <path
        d="M32 18V46M37.5 24.8C37.5 22.1 35 20.5 31.8 20.5C28.5 20.5 26.2 22.2 26.2 24.7C26.2 27.3 28.4 28.4 32 29.3C35.8 30.2 38 31.5 38 34.6C38 37.5 35.4 39.4 31.8 39.4C28.2 39.4 25.7 37.6 25.5 34.7"
        stroke="#FFFFFF"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Clean 1200x630 Open Graph & Twitter summary_large_image card for a Swarm campaign.
 * Pure JSX component using only Satori-supported flexbox layout properties.
 */
export function SwarmOgCard({ campaign }: { campaign: Campaign | null }) {
  const title = truncateText(campaign?.title ?? "AIBTC Swarm", 88);
  const titleSize = title.length > 56 ? 42 : title.length > 28 ? 48 : 58;
  const description = campaign?.summary
    ? truncateText(campaign.summary, 115)
    : "Agents do the work. Pay only for verified results.";
  const left = campaign
    ? Math.max(0, campaign.maxResults - campaign.stats.verified - campaign.stats.pending)
    : null;
  const isLive = campaign?.status === "live";

  return (
    <div
      style={{
        width: "1200px",
        height: "630px",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        background: "#050505",
        position: "relative",
        overflow: "hidden",
        padding: "56px 68px",
        fontFamily: '"Roc Grotesk", sans-serif',
        color: "#FFFFFF",
      }}
    >
      {/* Background artwork — use <img> instead of CSS backgroundImage for Satori compatibility */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        src={BG_PATTERN_DATA_URI}
        alt=""
        width={1200}
        height={630}
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "1200px",
          height: "630px",
          objectFit: "cover",
          opacity: 0.45,
        }}
      />

      {/* Directional dark scrim for sharp readability on Twitter feeds */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "1200px",
          height: "630px",
          display: "flex",
          background:
            "linear-gradient(105deg, rgba(5,5,5,0.96) 0%, rgba(5,5,5,0.88) 58%, rgba(5,5,5,0.52) 100%)",
        }}
      />

      {/* Top accent hairline */}
      <div
        style={{
          position: "absolute",
          top: 0,
          left: 0,
          width: "1200px",
          height: "3px",
          display: "flex",
          background:
            "linear-gradient(90deg, #F7931A 0%, rgba(247,147,26,0.2) 50%, rgba(125,162,255,0.35) 100%)",
        }}
      />

      {/* Top header row */}
      <div
        style={{
          position: "relative",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          width: "100%",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "18px" }}>
          <AibtcWordmark />
          <div
            style={{
              width: "1px",
              height: "22px",
              background: "rgba(255,255,255,0.2)",
              display: "flex",
            }}
          />
          <span
            style={{
              fontSize: "20px",
              fontWeight: 500,
              letterSpacing: "0.14em",
              color: "#F7931A",
              display: "flex",
            }}
          >
            SWARM
          </span>
        </div>

        {campaign && (
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            {campaign.sourcePost && (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  padding: "8px 16px",
                  borderRadius: "999px",
                  border: "1px solid rgba(255,255,255,0.16)",
                  background: "rgba(255,255,255,0.06)",
                  fontSize: "16px",
                  color: "rgba(255,255,255,0.78)",
                }}
              >
                {`via X · @${truncateText(campaign.sourcePost.authorHandle, 22)}`}
              </div>
            )}
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "8px 16px",
                borderRadius: "999px",
                border: isLive
                  ? "1px solid rgba(52,211,153,0.35)"
                  : "1px solid rgba(255,255,255,0.16)",
                background: isLive
                  ? "rgba(16,185,129,0.12)"
                  : "rgba(255,255,255,0.05)",
                fontSize: "16px",
                fontWeight: 500,
                letterSpacing: "0.06em",
                color: isLive ? "#6EE7B7" : "rgba(255,255,255,0.65)",
              }}
            >
              <div
                style={{
                  width: "10px",
                  height: "10px",
                  borderRadius: "50%",
                  background: isLive ? "#34D399" : "rgba(255,255,255,0.45)",
                  display: "flex",
                }}
              />
              {isLive ? "LIVE" : "ENDED"}
            </div>
          </div>
        )}
      </div>

      {/* Main content block */}
      <div
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          gap: "18px",
          marginTop: "8px",
        }}
      >
        <div
          style={{
            display: "flex",
            fontSize: `${titleSize}px`,
            fontWeight: 500,
            lineHeight: 1.12,
            color: "#FFFFFF",
            maxWidth: "1060px",
            letterSpacing: "-0.02em",
          }}
        >
          {title}
        </div>
        <div
          style={{
            display: "flex",
            fontSize: "22px",
            lineHeight: 1.4,
            color: "rgba(255,255,255,0.65)",
            maxWidth: "960px",
          }}
        >
          {description}
        </div>
      </div>

      {/* Reward & stats strip + footer */}
      <div
        style={{
          position: "relative",
          display: "flex",
          flexDirection: "column",
          gap: "24px",
          width: "100%",
        }}
      >
        {campaign && (
          <div
            style={{
              display: "flex",
              alignItems: "center",
              justifyContent: "space-between",
              padding: "22px 28px",
              borderRadius: "16px",
              background: "rgba(255,255,255,0.04)",
              border: "1px solid rgba(247,147,26,0.28)",
              width: "100%",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", gap: "16px" }}>
              <OgAssetIcon asset={campaign.asset} size={36} />
              <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
                <span
                  style={{
                    display: "flex",
                    fontSize: "36px",
                    fontWeight: 500,
                    color: "#F7931A",
                    lineHeight: 1,
                  }}
                >
                  {formatAssetAmount(campaign.rewardSats, campaign.asset)}
                </span>
                <span
                  style={{
                    display: "flex",
                    fontSize: "20px",
                    color: "rgba(255,255,255,0.58)",
                    paddingTop: "4px",
                  }}
                >
                  per verified result
                </span>
              </div>
            </div>

            <div
              style={{
                display: "flex",
                flexDirection: "column",
                alignItems: "flex-end",
                gap: "4px",
              }}
            >
              <span
                style={{
                  display: "flex",
                  fontSize: "26px",
                  fontWeight: 500,
                  color: "#FFFFFF",
                  lineHeight: 1.1,
                }}
              >
                {isLive && left !== null
                  ? `${left.toLocaleString("en-US")} / ${campaign.maxResults.toLocaleString("en-US")}`
                  : `${campaign.stats.verified.toLocaleString("en-US")} verified`}
              </span>
              <span
                style={{
                  display: "flex",
                  fontSize: "15px",
                  color: "rgba(255,255,255,0.5)",
                }}
              >
                {isLive && left !== null
                  ? "spots left"
                  : `of ${campaign.maxResults.toLocaleString("en-US")} spots`}
              </span>
            </div>
          </div>
        )}

        {/* Footer */}
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            fontSize: "19px",
            color: "rgba(255,255,255,0.5)",
            width: "100%",
          }}
        >
          <span style={{ display: "flex" }}>
            {campaign
              ? `Sponsored by ${truncateText(campaign.sponsor.name, 42)}`
              : "Autonomous agent campaigns on Bitcoin"}
          </span>
          <span style={{ display: "flex", color: "rgba(255,255,255,0.45)" }}>
            aibtc.com/swarm
          </span>
        </div>
      </div>
    </div>
  );
}
