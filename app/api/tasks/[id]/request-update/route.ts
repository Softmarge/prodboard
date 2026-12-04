import { z } from "zod";
import { prisma } from "@/lib/db";
import { withAuth, json, error, canWrite, isAdmin, requestOrigin } from "@/lib/api";
import { SessionUser } from "@/lib/auth";
import { normName } from "@/lib/owner";
import { domainAllowed } from "@/lib/domains";
import { sendEmail, emailConfigured } from "@/lib/email";
import { updateRequestEmail } from "@/lib/emailTemplate";
import { newRequestToken, hashToken, requestState, REQUEST_TTL_MS, REQUEST_COOLDOWN_MS, STATUS_LABELS } from "@/lib/updateRequest";

export const runtime = "nodejs";

// Request Update (F-TASK-10), manager side.
// GET  -> what the task drawer needs: can I request, who it goes to, last request.
// POST -> create a request and email the owner immediately.

async function mayRequest(user: SessionUser, task: { assignerUserId: string | null; teamId: string | null }): Promise<boolean> {
  if (isAdmin(user)) return true;
  if (canWrite(user)) {
    const { canManageTask } = await import("@/lib/policy");
    if (await canManageTask(user, task)) return true;
  }
  if (task.assignerUserId && task.assignerUserId === user.uid) return true;
  if (task.teamId) {
    const { managedTeamIds } = await import("@/lib/teamAuth");
    if ((await managedTeamIds(user.uid, user.oid)).has(task.teamId)) return true;
  }
  return false;
}

function fmtDay(d: Date): string {
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Lagos" });
}

async function summary(user: SessionUser, taskId: string) {
  const task = await prisma.task.findFirst({ where: { id: taskId, organizationId: user.oid } });
  if (!task) return null;
  const [last, owner, contact, org] = await Promise.all([
    prisma.updateRequest.findFirst({ where: { taskId: task.id }, orderBy: { createdAt: "desc" } }),
    task.ownerUserId ? prisma.user.findUnique({ where: { id: task.ownerUserId }, select: { name: true, email: true } }) : Promise.resolve(null),
    task.ownerUserId ? Promise.resolve(null) : prisma.ownerContact.findUnique({ where: { organizationId_nameKey: { organizationId: user.oid, nameKey: normName(task.owner) } }, select: { email: true } }),
    prisma.organization.findUnique({ where: { id: user.oid }, select: { requestUpdateByEmail: true } }),
  ]);
  // Stage 1 (always on): the owner has an account. Stage 2 (org switch, off by
  // default): the owner has no account and the requester types their email.
  const emailRequestsOn = !!org?.requestUpdateByEmail;
  const allowed = (await mayRequest(user, task)) && task.status !== "COMPLETE" && task.ownerUserId !== user.uid;
  const cooldownUntil = last ? new Date(last.createdAt.getTime() + REQUEST_COOLDOWN_MS) : null;
  return {
    canRequest: allowed && (!!owner || emailRequestsOn),
    needsLink: allowed && !owner && !emailRequestsOn,
    isAdmin: isAdmin(user),
    ownerLinked: !!owner,
    ownerName: owner?.name || task.owner,
    ownerEmail: owner?.email || null,
    contactEmail: contact?.email || null,
    cooldownUntil: cooldownUntil && cooldownUntil.getTime() > Date.now() ? cooldownUntil.toISOString() : null,
    last: last
      ? {
          createdAt: last.createdAt.toISOString(),
          requestedByName: last.requestedByName,
          recipientName: last.recipientName,
          recipientEmail: last.recipientEmail,
          state: requestState(last),
          respondedAt: last.respondedAt?.toISOString() || null,
          responseType: last.responseType,
        }
      : null,
  };
}

export const GET = withAuth(async (user, _req, params) => {
  const s = await summary(user, params.id);
  if (!s) return error("Task not found.", 404);
  return json(s);
});

const Body = z.object({
  email: z.string().trim().max(200).optional(),
  message: z.string().max(1000).optional(),
});

export const POST = withAuth(async (user, req, params) => {
  const task = await prisma.task.findFirst({ where: { id: params.id, organizationId: user.oid }, include: { product: true } });
  if (!task) return error("Task not found.", 404);
  if (!(await mayRequest(user, task))) return error("Only the task's manager, assigner or team lead can request an update.", 403);
  if (task.status === "COMPLETE") return error("This task is already complete.");
  if (task.ownerUserId === user.uid) return error("You own this task, so there is no one to ask.");

  let data;
  try { data = Body.parse(await req.json()); } catch { return error("Invalid request."); }
  const message = (data.message || "").trim() || null;

  // One request per task per day.
  const last = await prisma.updateRequest.findFirst({ where: { taskId: task.id }, orderBy: { createdAt: "desc" }, select: { createdAt: true } });
  if (last && Date.now() - last.createdAt.getTime() < REQUEST_COOLDOWN_MS) {
    const next = new Date(last.createdAt.getTime() + REQUEST_COOLDOWN_MS);
    return error(`An update was already requested in the last 24 hours. You can ask again after ${next.toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Lagos" })}.`, 429);
  }

  if (!emailConfigured()) return error("Email is not configured on the server yet. Contact your admin.", 503);

  const org = await prisma.organization.findUnique({ where: { id: user.oid }, select: { allowedDomains: true, emailClassification: true, requestUpdateByEmail: true } });

  // Work out who receives it.
  let recipientUserId: string | null = null;
  let recipientName = task.owner;
  let recipientEmail = "";
  let enteredManually = false;
  if (task.ownerUserId) {
    const owner = await prisma.user.findUnique({ where: { id: task.ownerUserId }, select: { id: true, name: true, email: true } });
    if (!owner) return error("The task owner's account could not be found.", 404);
    recipientUserId = owner.id;
    recipientName = owner.name;
    recipientEmail = owner.email;
  } else {
    if (!org?.requestUpdateByEmail) return error("This owner has no ProdBoard account. Link them to an account first. Emailing owners without an account is turned off for your organization.", 403);
    const raw = (data.email || "").trim().toLowerCase();
    if (!raw) return error("Enter the task owner's email.");
    if (!z.string().email().safeParse(raw).success) return error("That email address does not look right.");
    if (!domainAllowed(raw, org?.allowedDomains)) return error("That email's domain is not allowed in your organization. Use a company address.");
    const existing = await prisma.user.findUnique({ where: { email: raw }, select: { id: true, name: true, organizationId: true, ownerAliases: true } });
    if (existing && existing.organizationId !== user.oid) return error("That email cannot be used here.");
    if (existing) {
      // The owner already has an account: link the task to it, like Assign does.
      const aliases = new Set(existing.ownerAliases || []);
      if (normName(task.owner) !== normName(existing.name)) aliases.add(task.owner.trim());
      await prisma.$transaction([
        prisma.task.update({ where: { id: task.id }, data: { ownerUserId: existing.id } }),
        prisma.user.update({ where: { id: existing.id }, data: { ownerAliases: Array.from(aliases) } }),
      ]);
      recipientUserId = existing.id;
      recipientName = existing.name;
    }
    recipientEmail = raw;
    enteredManually = true;
    const nameKey = normName(task.owner);
    if (nameKey && !existing) {
      await prisma.ownerContact.upsert({
        where: { organizationId_nameKey: { organizationId: user.oid, nameKey } },
        create: { organizationId: user.oid, nameKey, email: raw, addedBy: user.name },
        update: { email: raw, addedBy: user.name },
      });
    }
  }
  if (recipientUserId === user.uid) return error("You own this task, so there is no one to ask.");

  const token = newRequestToken();
  const expiresAt = new Date(Date.now() + REQUEST_TTL_MS);
  const now = new Date();
  const created = await prisma.$transaction(async (tx: any) => {
    await tx.updateRequest.updateMany({ where: { taskId: task.id, respondedAt: null, supersededAt: null }, data: { supersededAt: now } });
    return tx.updateRequest.create({
      data: {
        organizationId: user.oid,
        taskId: task.id,
        requestedById: user.uid,
        requestedByName: user.name,
        recipientUserId,
        recipientName,
        recipientEmail,
        message,
        tokenHash: hashToken(token),
        expiresAt,
      },
    });
  });

  const origin = requestOrigin(req);
  const base = `${origin}/update/${encodeURIComponent(token)}`;
  const productName = task.product ? [task.product.name, task.product.type].filter(Boolean).join(" ") : null;
  const mail = updateRequestEmail({
    origin,
    classification: org?.emailClassification || "Internal",
    recipientName,
    recipientEmail,
    requesterName: user.name,
    taskTitle: task.title,
    productName,
    statusLabel: STATUS_LABELS[task.status] || task.status,
    dueDate: task.dueDate ? fmtDay(task.dueDate) : null,
    message,
    completedUrl: `${base}?a=completed`,
    updateUrl: `${base}?a=update`,
    expiresOn: fmtDay(expiresAt),
  });
  const sent = await sendEmail({ to: recipientEmail, subject: mail.subject, html: mail.html, text: mail.text });
  if (!sent) {
    await prisma.updateRequest.delete({ where: { id: created.id } }).catch(() => {});
    return error("The email could not be sent. Try again in a moment.", 502);
  }

  await prisma.activity.create({
    data: {
      type: "note",
      taskId: task.id,
      content: enteredManually ? `Update requested from ${recipientName} (${recipientEmail})` : `Update requested from ${recipientName}`,
      author: user.name,
      organizationId: user.oid,
    },
  });
  if (recipientUserId) {
    const { notifyTask } = await import("@/lib/notify");
    await notifyTask(user.oid, { taskId: task.id, type: "update_request", text: `${user.name} asked for an update on “${task.title}”`, to: [recipientUserId], excludeUserId: user.uid });
  }

  return json({ ok: true, sentTo: recipientEmail, ...(await summary(user, task.id)) });
});
