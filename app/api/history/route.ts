import { z } from "zod";
import { prisma } from "@/lib/db";
import { withAuth, json, error, canViewAll, canManageScoped } from "@/lib/api";
import { visibleWork } from "@/lib/visibleCore";
import { HISTORY_LIMIT } from "@/lib/constants";

export const runtime = "nodejs";

const Query = z.object({ from: z.string().datetime(), to: z.string().datetime() }).refine((q) => q.from <= q.to);

// Older activity for a past day or report period: everything in the period, plus
// each task's last status before its end. Read-only, and limited to the tasks
// this person can already see (the same rules as /api/bootstrap).
export const GET = withAuth(async (user, req) => {
  const params = new URL(req.url).searchParams;
  const q = Query.safeParse({ from: params.get("from"), to: params.get("to") });
  if (!q.success) return error("Give a valid period.");
  const from = new Date(q.data.from), to = new Date(q.data.to);

  const [products, tasks] = await Promise.all([
    prisma.product.findMany({ where: { organizationId: user.oid }, select: { id: true, pm: true } }),
    prisma.task.findMany({ where: { organizationId: user.oid }, select: { id: true, productId: true, ownerUserId: true, reviewerUserId: true, pending: true } }),
  ]);
  const seen = visibleWork(
    { uid: user.uid, name: user.name, admin: user.role === "ADMIN", viewAll: canViewAll(user), manages: canManageScoped(user) },
    products as any[], tasks as any[],
  );
  const ids = new Set<string>(seen.tasks.map((t: any) => t.id));

  const [last, period] = await Promise.all([
    // Newest first, so "distinct" keeps each task's last status change by then.
    prisma.activity.findMany({
      where: { organizationId: user.oid, taskId: { not: null }, type: { in: ["created", "status"] }, ts: { lte: to } },
      orderBy: { ts: "desc" }, distinct: ["taskId"],
    }),
    prisma.activity.findMany({
      where: { organizationId: user.oid, taskId: { not: null }, ts: { gte: from, lte: to } },
      orderBy: { ts: "desc" }, take: HISTORY_LIMIT,
    }),
  ]);
  const rows = new Map<string, any>();
  [...last, ...period].forEach((a: any) => { if (a.taskId && ids.has(a.taskId)) rows.set(a.id, a); });
  return json({ activity: Array.from(rows.values()), limited: period.length === HISTORY_LIMIT });
});
