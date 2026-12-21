import { prisma } from "@/lib/db";
import { withAuth, json, canViewAll, canManageScoped } from "@/lib/api";
import { visibleWork } from "@/lib/visibleCore";
import { ACTIVITY_LOAD, TEAM_BASE, HL_PRESET_DEFAULTS } from "@/lib/constants";

export const runtime = "nodejs";

// One call that loads everything the dashboard needs on open.
// A plain PM is scoped to the products they manage (product.pm matches their
// name); Admin (Lead PM) and Viewer see the whole organization.
export const GET = withAuth(async (user) => {
  const [org, allProducts, allTasks, allActivity, groups, me, highlightRows] = await Promise.all([
    prisma.organization.findUnique({ where: { id: user.oid } }),
    prisma.product.findMany({ where: { organizationId: user.oid }, orderBy: { name: "asc" } }),
    prisma.task.findMany({ where: { organizationId: user.oid }, orderBy: { createdAt: "desc" } }),
    prisma.activity.findMany({ where: { organizationId: user.oid }, orderBy: { ts: "desc" }, take: ACTIVITY_LOAD }),
    prisma.productGroup.findMany({ where: { userId: user.uid }, orderBy: { createdAt: "asc" }, select: { id: true, name: true, productIds: true, ownerNames: true, taskIds: true } }),
    prisma.user.findUnique({ where: { id: user.uid }, select: { activeGroupId: true, hlName1: true, hlColor1: true, hlName2: true, hlColor2: true } }),
    prisma.taskHighlight.findMany({ where: { userId: user.uid }, select: { taskId: true, color: true } }),
  ]);
  // Only honor an active group that still exists for this user.
  const activeGroupId = me?.activeGroupId && groups.some((g: any) => g.id === me.activeGroupId) ? me.activeGroupId : null;

  // Admins and viewers see everything; everyone else only their own scope.
  const viewAll = canViewAll(user);
  const { products, tasks } = visibleWork(
    { uid: user.uid, name: user.name, admin: user.role === "ADMIN", viewAll, manages: canManageScoped(user) },
    allProducts as any[], allTasks as any[],
  );
  // Activity follows the tasks a person can see. Entries with no task (product
  // changes) are shown only to people who see the whole organization.
  const visibleTaskIds = new Set(tasks.map((t: any) => t.id));
  const activity = allActivity.filter((a: any) => (a.taskId ? visibleTaskIds.has(a.taskId) : viewAll));

  const seen = new Set<string>();
  const teams: string[] = [];
  [...TEAM_BASE, ...(org?.teams ?? [])].forEach((t) => {
    if (t && !seen.has(t)) { seen.add(t); teams.push(t); }
  });

  const highlights: Record<string, string> = {};
  highlightRows.forEach((h: any) => { highlights[h.taskId] = h.color; });
  const highlightPresets = [
    { name: me?.hlName1 || HL_PRESET_DEFAULTS[0].name, color: me?.hlColor1 || HL_PRESET_DEFAULTS[0].color },
    { name: me?.hlName2 || HL_PRESET_DEFAULTS[1].name, color: me?.hlColor2 || HL_PRESET_DEFAULTS[1].color },
  ];

  const leadRows = await prisma.teamLead.findMany({ where: { userId: user.uid }, select: { teamId: true } });

  return json({
    me: { id: user.uid, name: user.name, email: user.email, role: user.role, viewAll: user.viewAll === true, capPm: user.capPm === true, capOwner: user.capOwner === true, capReviewer: user.capReviewer === true, leadTeamIds: leadRows.map((l: any) => l.teamId) },
    organization: org ? { id: org.id, name: org.name } : null,
    products,
    // All active products, for the owner/reviewer create picker (they are otherwise
    // scoped to products they already work on).
    pickableProducts: allProducts.filter((p: any) => !p.decommissioned).map((p: any) => ({ id: p.id, name: p.name, type: p.type, pm: p.pm, decommissioned: false })),
    tasks,
    activity,
    // True when older activity exists that was not sent; /api/history has it.
    activityFrom: allActivity.length === ACTIVITY_LOAD ? allActivity[allActivity.length - 1].ts : null,
    teams,
    groups,
    activeGroupId,
    highlights,
    highlightPresets,
  });
});
