/** GET /api/swarm/rate -> { btcUsd } (Coinbase spot, may be null). */
import { NextResponse } from "next/server";
import { getBtcUsd } from "@/lib/swarm/rate";

export async function GET() {
  return NextResponse.json({ btcUsd: await getBtcUsd(), source: "Coinbase spot" }, { headers: { "Cache-Control": "public, max-age=60" } });
}
