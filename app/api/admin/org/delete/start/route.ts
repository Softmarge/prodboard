import { z } from "zod";
import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { withAuth, error, json } from "@/lib/api";
import { verifyPassword } from "@/lib/auth";
import { sendEmail, emailConfigured } from "@/lib/email";
import { rateLimit, tooMany } from "@/lib/ratelimit";
import { dbUser, newCode6, sha256, maskEmail, codeEmail, CODE_TTL_MS, ORG_ACTIVE, RATE } from "@/lib/orgDeletion";

export const runtime = "nodejs";

const Body = z.object({
  orgName: z.string().max(300),
  password: z.string().min(1).max(200),
  exportAck: z.literal(true),
});

const fieldError = (field: string, message: string, status: number) => NextResponse.json({ error: message, field }, { status });

// Step 1 of a delete request (FR-04, FR-05 a+b, FR-07, FR-10): check the typed
// organisation name and the admin's password, then email a 6-digit code to the
// admin. A newer request replaces any earlier code for this organisation.
export const POST = withAuth(async (user, req) => {
  const rl = await rateLimit("orgdel-start", user.uid, RATE.start);
  if (!rl.ok) return tooMany(rl.retryAfter, "Too many delete requests. Please wait and try again.");
  const me = await dbUser(user.uid);
  if (!me || me.role !== "ADMIN" || me.organizationId !== user.oid) return error("Only an admin can delete the organisation.", 403);

  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return error("Type the organisation name, enter your password, and confirm the export checkbox.");
  }
  const org = await prisma.organization.findUnique({ where: { id: user.oid }, select: { id: true, name: true, status: true } });
  if (!org) return error("Organisation not found.", 404);
  if (org.status !== ORG_ACTIVE) return error("Deletion already requested.", 409);
  // Exact, case-sensitive match against the stored name.
  if (data.orgName !== org.name) return fieldError("orgName", "That doesn't match the organisation name. Type it exactly as shown.", 400);
  if (!(await verifyPassword(data.password, me.passwordHash))) return fieldError("password", "That password is incorrect.", 401);
  if (!emailConfigured()) return error("Email is not configured on the server, so the confirmation code cannot be sent.", 503);

  const code = newCode6();
  const expiresAt = new Date(Date.now() + CODE_TTL_MS);
  await prisma.pendingOrgDeletion.upsert({
    where: { organizationId: org.id },
    update: { userId: me.id, codeHash: sha256(code), attempts: 0, expiresAt, createdAt: new Date() },
    create: { organizationId: org.id, userId: me.id, codeHash: sha256(code), attempts: 0, expiresAt },
  });
  const msg = codeEmail({ orgName: org.name, code });
  const sent = await sendEmail({ to: me.email, ...msg });
  if (!sent) {
    await prisma.pendingOrgDeletion.deleteMany({ where: { organizationId: org.id, userId: me.id } });
    return error("Could not send the code. Try again shortly.", 502);
  }
  return json({ ok: true, maskedEmail: maskEmail(me.email), expiresAt: expiresAt.toISOString() });
});
