import { z } from "zod";
import { NextResponse } from "next/server";
import { withAuth, error, json } from "@/lib/api";
import { verifyPassword } from "@/lib/auth";
import { rateLimit, tooMany } from "@/lib/ratelimit";
import { dbUser, cancelDeletion, emailDeletionCancelled, RATE } from "@/lib/orgDeletion";

export const runtime = "nodejs";

const Body = z.object({ password: z.string().min(1).max(200) });

// FR-17..19: any admin cancels during the 14 days, with password re-entry. The
// organisation returns to Active and every member is emailed.
export const POST = withAuth(async (user, req) => {
  const rl = await rateLimit("orgdel-cancel", user.uid, RATE.cancel);
  if (!rl.ok) return tooMany(rl.retryAfter, "Too many attempts. Please wait and try again.");
  const me = await dbUser(user.uid);
  if (!me || me.role !== "ADMIN" || me.organizationId !== user.oid) return error("Only an admin can cancel the deletion.", 403);
  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return NextResponse.json({ error: "Enter your password.", field: "password" }, { status: 400 });
  }
  if (!(await verifyPassword(data.password, me.passwordHash))) {
    return NextResponse.json({ error: "That password is incorrect.", field: "password" }, { status: 401 });
  }
  const r = await cancelDeletion({ orgId: user.oid, byName: me.name });
  if (!r.ok) return error("This organisation is not pending deletion.", 409);
  await emailDeletionCancelled(user.oid, { orgName: r.orgName, cancelledByName: me.name });
  return json({ ok: true });
});
