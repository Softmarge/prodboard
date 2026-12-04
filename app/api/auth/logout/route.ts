import { clearSession } from "@/lib/auth";
import { NextResponse } from "next/server";
import { json } from "@/lib/api";

export const runtime = "nodejs";

// GET clears a dead session and returns to sign-in (used by the dashboard when
// the account no longer exists, so the stale cookie cannot loop /login back to
// /dashboard).
export async function GET(req: Request) {
  clearSession();
  return NextResponse.redirect(new URL("/login", req.url));
}

export async function POST() {
  clearSession();
  return json({ ok: true });
}
