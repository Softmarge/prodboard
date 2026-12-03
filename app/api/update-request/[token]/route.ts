import { z } from "zod";
import { prisma } from "@/lib/db";
import { json, error } from "@/lib/api";
import { rateLimit, tooMany, clientIp, LIMITS } from "@/lib/ratelimit";
import { findByToken, requestState, accountStatus, onboardingDetails, STATUS_LABELS } from "@/lib/updateRequest";

export const runtime = "nodejs";

// Request Update (F-TASK-10), owner side. Public: the emailed token is the
// authorization, scoped to one task. GET never changes anything (safe for email
// link scanners); the owner's answer is a POST from the confirm page.

export async function GET(req: Request, { params }: { params: { token: string } }) {
  const rl = await rateLimit("updreq", clientIp(req), LIMITS.verify);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const r = await findByToken(params.token);
  if (!r) return error("This link is not valid. Ask the sender for a new one.", 404);
  const product = r.task.productId ? await prisma.product.findUnique({ where: { id: r.task.productId }, select: { name: true, type: true } }) : null;
  const account = await accountStatus(r);
  return json({
    state: requestState(r),
    recipientName: r.recipientName,
    requesterName: r.requestedByName,
    message: r.message,
    responseType: r.responseType,
    task: {
      title: r.task.title,
      product: product ? [product.name, product.type].filter(Boolean).join(" ") : null,
      status: STATUS_LABELS[r.task.status] || r.task.status,
      dueDate: r.task.dueDate ? r.task.dueDate.toISOString() : null,
    },
    account,
    details: account === "can_join" ? await onboardingDetails(r) : null,
  });
}

const Body = z.object({
  action: z.enum(["completed", "update"]),
  note: z.string().max(1000).optional(),
  blocked: z.boolean().optional(),
});

export async function POST(req: Request, { params }: { params: { token: string } }) {
  const rl = await rateLimit("updreq", clientIp(req), LIMITS.verify);
  if (!rl.ok) return tooMany(rl.retryAfter);
  let data;
  try { data = Body.parse(await req.json()); } catch { return error("Invalid answer."); }
  const note = (data.note || "").trim();
  if (data.action === "update" && !note) return error("Type your update first.");
  if (data.blocked && data.action !== "update") return error("Invalid answer.");

  const r = await findByToken(params.token);
  if (!r) return error("This link is not valid. Ask the sender for a new one.", 404);
  const state = requestState(r);
  if (state === "responded") return error("You have already answered this request. Thank you.", 409);
  if (state === "superseded") return error("A newer request was sent for this task. Use the link in the latest email.", 410);
  if (state === "expired") return error("This link has expired. Ask the sender for a new one.", 410);

  const responseType = data.action === "completed" ? "completed" : data.blocked ? "blocked" : "update";
  // Claim the request atomically so a double-click or replay cannot apply twice.
  const claimed = await prisma.updateRequest.updateMany({
    where: { id: r.id, respondedAt: null, supersededAt: null, expiresAt: { gt: new Date() } },
    data: { respondedAt: new Date(), responseType, responseNote: note || null },
  });
  if (claimed.count !== 1) return error("You have already answered this request. Thank you.", 409);

  const task = await prisma.task.findUnique({ where: { id: r.taskId } });
  if (!task) return error("This task no longer exists.", 404);
  const oid = r.organizationId;
  let author = r.recipientName;
  if (r.recipientUserId) {
    const u = await prisma.user.findUnique({ where: { id: r.recipientUserId }, select: { name: true } });
    if (u?.name) author = u.name;
  }
  const hasDates = !!(task.startDate && task.dueDate);
  const { notifyTask } = await import("@/lib/notify");

  if (responseType === "completed") {
    const moveToReview = task.status !== "COMPLETE" && task.status !== "IN_REVIEW" && hasDates;
    await prisma.$transaction(async (tx: any) => {
      if (task.status !== "COMPLETE") {
        await tx.task.update({ where: { id: task.id }, data: { ownerDoneAt: new Date(), ownerDoneBy: author, ...(moveToReview ? { status: "IN_REVIEW" } : {}) } });
      }
      if (moveToReview) {
        await tx.activity.create({ data: { type: "status", taskId: task.id, fromStatus: task.status, toStatus: "IN_REVIEW", author, organizationId: oid } });
      }
      const extra = !hasDates && task.status !== "COMPLETE" && task.status !== "IN_REVIEW" ? " Status not moved to In review because the task has no start or due date yet." : "";
      await tx.activity.create({ data: { type: "note", taskId: task.id, content: `Replied to ${r.requestedByName}'s update request: task completed (awaiting confirmation).${note ? ` ${note}` : ""}${extra}`, author, organizationId: oid } });
    });
    await notifyTask(oid, { taskId: task.id, type: "owner_done", text: `${author} says “${task.title}” is completed, awaiting your confirmation`, to: [r.requestedById], includePm: true, includeAdmins: true, excludeUserId: r.recipientUserId || undefined });
  } else {
    const blocked = responseType === "blocked";
    const moveToBlocked = blocked && task.status !== "BLOCKED" && task.status !== "COMPLETE" && hasDates;
    await prisma.$transaction(async (tx: any) => {
      if (blocked) await tx.task.update({ where: { id: task.id }, data: { blocker: note.slice(0, 400), ...(moveToBlocked ? { status: "BLOCKED" } : {}) } });
      if (moveToBlocked) {
        await tx.activity.create({ data: { type: "status", taskId: task.id, fromStatus: task.status, toStatus: "BLOCKED", author, organizationId: oid } });
      }
      await tx.activity.create({ data: { type: "note", taskId: task.id, content: `${blocked ? "Blocked" : "Update"} (replying to ${r.requestedByName}'s request): ${note}`, author, organizationId: oid } });
    });
    await notifyTask(oid, { taskId: task.id, type: "update_reply", text: `${author} ${blocked ? "reported a blocker on" : "shared an update on"} “${task.title}”`, to: [r.requestedById], includePm: true, excludeUserId: r.recipientUserId || undefined });
  }

  const account = await accountStatus(r);
  return json({ ok: true, responseType, account, details: account === "can_join" ? await onboardingDetails(r) : null });
}
