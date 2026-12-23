import { getCloudflareContext } from "@opennextjs/cloudflare";

export interface SwarmOgFont {
  name: string;
  data: ArrayBuffer;
  weight: 400 | 500;
  style: "normal";
}

const FONT_FILES: ReadonlyArray<{ path: string; weight: 400 | 500 }> = [
  { path: "/fonts/RocGrotesk-Regular.woff", weight: 400 },
  { path: "/fonts/RocGrotesk-WideMedium.woff", weight: 500 },
];

let cachedFontsPromise: Promise<SwarmOgFont[]> | null = null;

async function readFontBuffer(fontPath: string): Promise<ArrayBuffer | null> {
  // 1. Try Cloudflare Workers static assets binding first.
  try {
    const { env } = await getCloudflareContext({ async: true });
    if (env.ASSETS) {
      const res = await env.ASSETS.fetch(new Request(`https://assets.local${fontPath}`));
      if (res.ok) {
        return await res.arrayBuffer();
      }
    }
  } catch {
    // Outside Worker context or ASSETS unavailable — fall through to fs.
  }

  // 2. Fall back to reading from public/ on Node (next dev / scripts / tests).
  try {
    const { readFile } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const relative = fontPath.startsWith("/") ? fontPath.slice(1) : fontPath;
    const buf = await readFile(join(process.cwd(), "public", relative));
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  } catch {
    return null;
  }
}

/**
 * Load Roc Grotesk Regular (400) and WideMedium (500) fonts for Satori/ImageResponse.
 * Memoized at module scope so repeat requests reuse the decoded ArrayBuffers.
 * Returns [] if fonts cannot be loaded so ImageResponse falls back cleanly.
 */
export function loadSwarmOgFonts(): Promise<SwarmOgFont[]> {
  if (!cachedFontsPromise) {
    cachedFontsPromise = (async () => {
      const results = await Promise.all(
        FONT_FILES.map(async ({ path, weight }): Promise<SwarmOgFont | null> => {
          const data = await readFontBuffer(path);
          if (!data) return null;
          return { name: "Roc Grotesk", data, weight, style: "normal" };
        })
      );
      const loaded = results.filter((f): f is SwarmOgFont => f !== null);
      if (loaded.length === 0) {
        cachedFontsPromise = null;
      }
      return loaded;
    })();
  }
  return cachedFontsPromise;
}
