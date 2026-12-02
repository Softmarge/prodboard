import { z } from "zod";
import { prisma } from "@/lib/db";
import { withAuth, json, error, canWrite, isAdmin } from "@/lib/api";
import { normName } from "@/lib/owner";

export const runtime = "nodejs";

// Owner directory for the task form's people picker.
// - `members`: accounts in this organization (they have an email and can sign in),
//   with any owner labels already linked to them.
// - `named`: free-text owner/reviewer labels on tasks that are not an account yet,
//   with how many tasks carry each label.
export const GET = withAuth(async (user) => {
  if (!canWrite(user)) return error("Only a PM can browse owners.", 403);
  const [users, tasks] = await Promise.all([
    prisma.user.findMany({
      where: { organizationId: user.oid },
      select: { id: true, name: true, email: true, ownerAliases: true, lockedAt: true },
      orderBy: { name: "asc" },
    }),
    prisma.task.findMany({ where: { organizationId: user.oid }, select: { owner: true, reviewer: true } }),
  ]);

  const known = new Set<string>();
  users.forEach((u: any) => {
    known.add(normName(u.name));
    (u.ownerAliases || []).forEach((a: string) => known.add(normName(a)));
  });

  const counts = new Map<string, { label: string; count: number }>();
  const add = (raw?: string | null) => {
    const label = (raw || "").trim();
    const key = normName(label);
    if (!key || known.has(key)) return;
    const cur = counts.get(key);
    if (cur) cur.count++;
    else counts.set(key, { label, count: 1 });
  };
  tasks.forEach((t: any) => { add(t.owner); add(t.reviewer); });

  return json({
    members: users
      .filter((u: any) => !u.lockedAt)
      .map((u: any) => ({ id: u.id, name: u.name, email: u.email, aliases: u.ownerAliases || [] })),
    named: Array.from(counts.values()).sort((a, b) => a.label.localeCompare(b.label)),
    canLink: isAdmin(user),
  });
});

const Link = z.object({ label: z.string().trim().min(1).max(120), userId: z.string().min(1) });

// Admin: link a named (free-text) owner to an existing account. Every unlinked
// task whose owner or reviewer label matches is linked, and the label becomes an
// alias of the account so future tasks typed with it link automatically.
export const POST = withAuth(async (user, req) => {
  if (!isAdmin(user)) return error("Only an admin can link a named owner to an account.", 403);
  let data;
  try { data = Link.parse(await req.json()); } catch { return error("Pick a name and an account to link."); }

  const target = await prisma.user.findFirst({
    where: { id: data.userId, organizationId: user.oid },
    select: { id: true, name: true, ownerAliases: true, lockedAt: true },
  });
  if (!target) return error("Pick a member of your organization.", 404);
  if (target.lockedAt) return error("That account is locked. Unlock it first.", 400);

  const key = normName(data.label);
  // The label must not already belong to a different account.
  const others = await prisma.user.findMany({
    where: { organizationId: user.oid, id: { not: target.id } },
    select: { name: true, ownerAliases: true },
  });
  const clash = others.find((u: any) => normName(u.name) === key || (u.ownerAliases || []).some((a: string) => normName(a) === key));
  if (clash) return error(`“${data.label}” is already linked to ${clash.name}.`, 409);

  const aliases = new Set<string>((target.ownerAliases || []) as string[]);
  if (normName(target.name) !== key && ![...aliases].some((a) => normName(a) === key)) aliases.add(data.label);

  const match = { equals: data.label, mode: "insensitive" as const };
  const result = await prisma.$transaction(async (tx: any) => {
    const owned = await tx.task.updateMany({ where: { organizationId: user.oid, ownerUserId: null, owner: match }, data: { ownerUserId: target.id } });
    const reviewed = await tx.task.updateMany({ where: { organizationId: user.oid, reviewerUserId: null, reviewer: match }, data: { reviewerUserId: target.id } });
    await tx.user.update({ where: { id: target.id }, data: { ownerAliases: Array.from(aliases) } });
    return { owned: owned.count, reviewed: reviewed.count };
  });

  if (target.id !== user.uid && (result.owned || result.reviewed)) {
    try {
      const { notifyTask } = await import("@/lib/notify");
      const n = result.owned + result.reviewed;
      await notifyTask(user.oid, { taskId: null, type: "assigned", text: `${user.name} linked ${n} task${n === 1 ? "" : "s"} under “${data.label}” to your account`, to: [target.id] });
    } catch { /* notification is best-effort */ }
  }
  return json({ ok: true, label: data.label, userId: target.id, userName: target.name, ...result });
});
