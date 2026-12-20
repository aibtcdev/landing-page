/** GET /api/swarm/payouts (admin): verified entries waiting to be paid. */
import { NextResponse } from "next/server";
import { isAdmin } from "@/lib/swarm/admin";
import { swarmDb } from "@/lib/swarm/data";
import { dbPayoutQueue } from "@/lib/swarm/db";

export async function GET(req: Request) {
  if (!(await isAdmin(req))) return NextResponse.json({ error: "Not authorised." }, { status: 401 });
  const db = await swarmDb();
  if (!db) return NextResponse.json({ error: "Swarm storage is not configured." }, { status: 503 });
  return NextResponse.json({ payouts: await dbPayoutQueue(db) }, { headers: { "Cache-Control": "no-store" } });
}
