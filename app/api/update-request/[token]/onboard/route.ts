import { z } from "zod";
import { prisma } from "@/lib/db";
import { hashPassword, setSession, sessionFromAccount } from "@/lib/auth";
import { json, error } from "@/lib/api";
import { passwordProblem } from "@/lib/password";
import { domainAllowed } from "@/lib/domains";
import { normName } from "@/lib/owner";
import { rateLimit, tooMany, clientIp, LIMITS } from "@/lib/ratelimit";
import { findByToken, splitName } from "@/lib/updateRequest";

export const runtime = "nodejs";

// Name, organization and team come from the request and cannot be changed here.
const Body = z.object({
  password: z.string().max(200),
  acceptedTerms: z.boolean().optional(),
});

// "Yes, set me up" after answering an update request. The owner proved they
// control the address by opening the emailed link, so no extra code is sent.
// The account joins the task's organization as a Task owner, is linked to every
// task under their owner label, and joins the task's team.
export async function POST(req: Request, { params }: { params: { token: string } }) {
  const rl = await rateLimit("updreq", clientIp(req), LIMITS.verify);
  if (!rl.ok) return tooMany(rl.retryAfter);
  let data;
  try { data = Body.parse(await req.json()); } catch { return error("Enter a password."); }
  const pw = passwordProblem(data.password);
  if (pw) return error(pw);
  if (data.acceptedTerms !== true) return error("Please accept the Terms of Service and Privacy Policy to continue.");

  const r = await findByToken(params.token);
  if (!r) return error("This link is not valid.", 404);
  if (!r.respondedAt) return error("Answer the update request first.");
  if (r.expiresAt.getTime() < Date.now()) return error("This link has expired. Ask your manager for an invite instead.", 410);
  if (r.onboardedUserId || r.recipientUserId) return error("You already have a ProdBoard account. Sign in instead.", 409);

  const email = r.recipientEmail.trim().toLowerCase();
  if (await prisma.user.findUnique({ where: { email }, select: { id: true } })) return error("An account with this email already exists. Sign in instead.", 409);
  const org = await prisma.organization.findUnique({ where: { id: r.organizationId }, select: { id: true, allowedDomains: true } });
  if (!org) return error("This link is not valid.", 404);
  if (!domainAllowed(email, org.allowedDomains)) return error("Your email domain is not allowed in this organization. Ask your manager for an invite.", 403);

  const { firstName, surname } = splitName(r.recipientName);
  if (!firstName) return error("Your name is missing on this task. Contact your organization admin to set it up.", 400);
  const displayName = firstName;
  const { nameTaken } = await import("@/lib/names");
  if (await nameTaken(org.id, displayName)) {
    return error(`Someone in this organization already uses the name “${displayName}”. Contact your organization admin so they can set up your account.`, 409);
  }

  const label = r.recipientName.trim();
  const passwordHash = await hashPassword(data.password);
  const user = await prisma.user.create({
    data: {
      email,
      name: displayName,
      firstName,
      surname: surname || null,
      passwordHash,
      role: "TASK_OWNER",
      organizationId: org.id,
      ownerAliases: label && normName(label) !== normName(displayName) ? [label] : [],
    },
  });

  // Link every unlinked task carrying their owner/reviewer label.
  const key = normName(label);
  if (key) {
    const [ownerTasks, reviewerTasks] = await Promise.all([
      prisma.task.findMany({ where: { organizationId: org.id, ownerUserId: null }, select: { id: true, owner: true } }),
      prisma.task.findMany({ where: { organizationId: org.id, reviewerUserId: null }, select: { id: true, reviewer: true } }),
    ]);
    const ownIds = ownerTasks.filter((t: any) => normName(t.owner) === key).map((t: any) => t.id);
    const revIds = reviewerTasks.filter((t: any) => normName(t.reviewer || "") === key).map((t: any) => t.id);
    if (ownIds.length) await prisma.task.updateMany({ where: { id: { in: ownIds } }, data: { ownerUserId: user.id } });
    if (revIds.length) await prisma.task.updateMany({ where: { id: { in: revIds } }, data: { reviewerUserId: user.id } });
    await prisma.ownerContact.deleteMany({ where: { organizationId: org.id, nameKey: key } });
  }

  // Join the task's team as an active, primary member.
  if (r.task.teamId) {
    await prisma.teamMembership.create({ data: { userId: user.id, teamId: r.task.teamId, status: "active", isPrimary: true } }).catch(() => {});
  }

  const { joinGeneralIfTeamless } = await import("@/lib/policy");
  await joinGeneralIfTeamless(user.id, org.id);

  await prisma.updateRequest.update({ where: { id: r.id }, data: { onboardedUserId: user.id } });
  await prisma.activity.create({ data: { type: "note", taskId: r.taskId, content: `${displayName} joined ProdBoard from an update request`, author: displayName, organizationId: org.id } });
  if (r.requestedById) {
    const { notifyTask } = await import("@/lib/notify");
    await notifyTask(org.id, { taskId: r.taskId, type: "member_joined", text: `${displayName} joined ProdBoard after answering your update request`, to: [r.requestedById] });
  }

  await setSession(sessionFromAccount(user as any));
  return json({ ok: true });
}
