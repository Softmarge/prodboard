import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Public uptime endpoint (FRD F-OPS-SYS-5). App status, database reachability,
// and (once kill switches ship) the global switch state. Never gated by auth
// or by kill switches.
export async function GET() {
  let db = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    db = true;
  } catch {
    db = false;
  }
  return NextResponse.json(
    { status: db ? "ok" : "degraded", db, killSwitch: "on", time: new Date().toISOString() },
    { status: db ? 200 : 503 },
  );
}
