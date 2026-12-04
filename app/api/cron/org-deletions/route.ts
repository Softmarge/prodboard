import { json, error } from "@/lib/api";
import { cronAuthorized, cronConfigured } from "@/lib/cron";
import { runDueDeletions } from "@/lib/orgDeletion";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Daily deletion job (FR-20..25), called by an external scheduler at 02:00
// Africa/Lagos with ?key=CRON_SECRET. Safe to call more than once: every step is
// conditional and idempotent. The response holds counts and IDs only.
async function run(req: Request) {
  if (!cronConfigured()) return error("Deletion cron is not configured (set CRON_SECRET).", 503);
  if (!cronAuthorized(req)) return error("Unauthorized.", 401);
  const summary = await runDueDeletions();
  console.log("[org-deletion] run", JSON.stringify(summary));
  return json({ ok: true, ...summary });
}

export async function GET(req: Request) { return run(req); }
export async function POST(req: Request) { return run(req); }
