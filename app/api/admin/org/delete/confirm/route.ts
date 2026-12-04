import { z } from "zod";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { withAuth, error, json } from "@/lib/api";
import { rateLimit, tooMany } from "@/lib/ratelimit";
import {
  dbUser, codeMatches, requestDeletion, emailDeletionRequested,
  CODE_MAX_ATTEMPTS, RATE, SOURCE_IN_APP,
} from "@/lib/orgDeletion";

export const runtime = "nodejs";

const Body = z.object({
  code: z.string().regex(/^\d{6}$/),
  reason: z.string().max(500).optional(),
});

const codeError = (message: string, status: number) => NextResponse.json({ error: message, field: "code" }, { status });

// Step 2 (FR-05 c, FR-08, FR-09): check the emailed code, then move the
// organisation to Pending deletion for 14 days, write the register, and email
// every member.
export const POST = withAuth(async (user, req) => {
  const rl = await rateLimit("orgdel-confirm", user.uid, RATE.confirm);
  if (!rl.ok) return tooMany(rl.retryAfter, "Too many attempts. Please wait and try again.");
  const me = await dbUser(user.uid);
  if (!me || me.role !== "ADMIN" || me.organizationId !== user.oid) return error("Only an admin can delete the organisation.", 403);

  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return codeError("Enter the 6-digit code from the email.", 400);
  }
  const pending = await prisma.pendingOrgDeletion.findUnique({ where: { organizationId: user.oid } });
  // A newer request from another admin replaces this one's code.
  if (!pending || pending.userId !== me.id) return codeError("This code is no longer valid. Send a new code.", 400);
  if (pending.expiresAt < new Date()) {
    await prisma.pendingOrgDeletion.deleteMany({ where: { id: pending.id } });
    return codeError("That code has expired. Send a new code.", 400);
  }
  if (pending.attempts >= CODE_MAX_ATTEMPTS) {
    await prisma.pendingOrgDeletion.deleteMany({ where: { id: pending.id } });
    return codeError("Too many incorrect attempts. Send a new code.", 429);
  }
  if (!codeMatches(data.code, pending.codeHash)) {
    const left = CODE_MAX_ATTEMPTS - (pending.attempts + 1);
    if (left <= 0) {
      await prisma.pendingOrgDeletion.deleteMany({ where: { id: pending.id } });
      return codeError("Too many incorrect attempts. Send a new code.", 429);
    }
    await prisma.pendingOrgDeletion.update({ where: { id: pending.id }, data: { attempts: { increment: 1 } } });
    return codeError(`Incorrect code. ${left} attempt${left === 1 ? "" : "s"} left.`, 400);
  }

  const r = await requestDeletion({
    orgId: user.oid,
    requester: { id: me.id, name: me.name, role: me.role, email: me.email },
    reason: data.reason,
    source: SOURCE_IN_APP,
  });
  if (!r.ok) return error(r.reason === "already_pending" ? "Deletion already requested." : "Organisation not found.", r.reason === "already_pending" ? 409 : 404);

  const emailed = await emailDeletionRequested(user.oid, { orgName: r.orgName, requestedByName: me.name, scheduledFor: r.scheduledFor });
  return json({ ok: true, scheduledFor: r.scheduledFor.toISOString(), membersEmailed: emailed });
});
