import { prisma } from "@/lib/db";

// ProdBoard Ops metrics. PRIVACY RULE (FRD section 5): everything here returns
// counts, dates and metadata only, plus the name and email of each org's admins
// for customer contact. No task titles, notes, comments, product names or
// member names beyond admins. Every query below is an aggregate or an
// admin-only lookup; keep it that way.

const DAY = 24 * 60 * 60 * 1000;
function ago(ms: number): Date {
  return new Date(Date.now() - ms);
}

function pctChange(current: number, previous: number): number | null {
  if (previous === 0) return current === 0 ? 0 : null; // null = no baseline
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

export type Overview = Awaited<ReturnType<typeof overview>>;

export async function overview() {
  const d1 = ago(DAY);
  const d7 = ago(7 * DAY);
  const d14 = ago(14 * DAY);
  const d30 = ago(30 * DAY);
  const d60 = ago(60 * DAY);
  const d90 = ago(90 * DAY);

  const [
    orgsTotal,
    orgsPendingDeletion,
    orgsCreated30,
    orgsCreatedPrev30,
    activeOrgRows,
    usersTotal,
    wau,
    dau,
    tasksCreated7,
    tasksCreatedPrev7,
    tasksUpdated7,
    tasksOpen,
    tasksBlocked,
    invitesSent30,
    invitesAccepted30,
    orgsFor90,
  ] = await Promise.all([
    prisma.organization.count(),
    prisma.organization.count({ where: { status: "PENDING_DELETION" } }),
    prisma.organization.count({ where: { createdAt: { gte: d30 } } }),
    prisma.organization.count({ where: { createdAt: { gte: d60, lt: d30 } } }),
    prisma.user.groupBy({ by: ["organizationId"], where: { lastSeenAt: { gte: d14 } } }),
    prisma.user.count(),
    prisma.user.count({ where: { lastSeenAt: { gte: d7 } } }),
    prisma.user.count({ where: { lastSeenAt: { gte: d1 } } }),
    prisma.task.count({ where: { createdAt: { gte: d7 } } }),
    prisma.task.count({ where: { createdAt: { gte: ago(14 * DAY), lt: d7 } } }),
    prisma.task.count({ where: { updatedAt: { gte: d7 } } }),
    prisma.task.count({ where: { status: { not: "COMPLETE" } } }),
    prisma.task.count({ where: { status: "BLOCKED" } }),
    prisma.inviteLink.count({ where: { createdAt: { gte: d30 } } }),
    prisma.inviteLink.count({ where: { usedAt: { gte: d30 } } }),
    prisma.organization.findMany({ where: { createdAt: { gte: d90 } }, select: { id: true, createdAt: true } }),
  ]);

  // Activation: of orgs created in the last 90 days, the share that created at
  // least one product and one task within 7 days of creation.
  let activated = 0;
  for (const o of orgsFor90 as { id: string; createdAt: Date }[]) {
    const within = new Date(o.createdAt.getTime() + 7 * DAY);
    const [p, t] = await Promise.all([
      prisma.product.count({ where: { organizationId: o.id, createdAt: { lte: within } } }),
      prisma.task.count({ where: { organizationId: o.id, createdAt: { lte: within } } }),
    ]);
    if (p > 0 && t > 0) activated++;
  }
  const activationRate = orgsFor90.length ? Math.round((activated / orgsFor90.length) * 1000) / 10 : null;

  return {
    asOf: new Date().toISOString(),
    orgs: {
      total: orgsTotal,
      active: (activeOrgRows as unknown[]).length,
      pendingDeletion: orgsPendingDeletion,
      created30: orgsCreated30,
      created30Change: pctChange(orgsCreated30, orgsCreatedPrev30),
    },
    users: { total: usersTotal, wau, dau },
    tasks: {
      created7: tasksCreated7,
      created7Change: pctChange(tasksCreated7, tasksCreatedPrev7),
      updated7: tasksUpdated7,
      open: tasksOpen,
      blocked: tasksBlocked,
    },
    activation: { rate: activationRate, cohort: orgsFor90.length },
    invites: { sent30: invitesSent30, accepted30: invitesAccepted30 },
  };
}

export type DirectoryRow = {
  id: string;
  name: string;
  createdAt: string;
  status: string;
  members: number;
  activeMembers7: number;
  openTasks: number;
  tasksUpdated7: number;
  lastActivityAt: string | null;
  daysSinceActivity: number | null;
  churnRisk: boolean;
};

export async function directory(): Promise<DirectoryRow[]> {
  const d7 = ago(7 * DAY);
  const [orgs, members, active7, lastSeen, openTasks, updated7] = await Promise.all([
    prisma.organization.findMany({ select: { id: true, name: true, createdAt: true, status: true }, orderBy: { createdAt: "asc" } }),
    prisma.user.groupBy({ by: ["organizationId"], _count: { _all: true } }),
    prisma.user.groupBy({ by: ["organizationId"], where: { lastSeenAt: { gte: d7 } }, _count: { _all: true } }),
    prisma.user.groupBy({ by: ["organizationId"], _max: { lastSeenAt: true } }),
    prisma.task.groupBy({ by: ["organizationId"], where: { status: { not: "COMPLETE" } }, _count: { _all: true } }),
    prisma.task.groupBy({ by: ["organizationId"], where: { updatedAt: { gte: d7 } }, _count: { _all: true } }),
  ]);

  const countMap = (rows: any[]) => new Map(rows.map((r) => [r.organizationId, r._count?._all ?? 0]));
  const mMembers = countMap(members as any[]);
  const mActive = countMap(active7 as any[]);
  const mOpen = countMap(openTasks as any[]);
  const mUpdated = countMap(updated7 as any[]);
  const mLast = new Map((lastSeen as any[]).map((r) => [r.organizationId, r._max?.lastSeenAt as Date | null]));

  const now = Date.now();
  return (orgs as any[]).map((o) => {
    const last = mLast.get(o.id) ?? null;
    const days = last ? Math.floor((now - new Date(last).getTime()) / DAY) : null;
    return {
      id: o.id,
      name: o.name,
      createdAt: o.createdAt.toISOString(),
      status: o.status,
      members: mMembers.get(o.id) ?? 0,
      activeMembers7: mActive.get(o.id) ?? 0,
      openTasks: mOpen.get(o.id) ?? 0,
      tasksUpdated7: mUpdated.get(o.id) ?? 0,
      lastActivityAt: last ? new Date(last).toISOString() : null,
      daysSinceActivity: days,
      churnRisk: days === null || days >= 14,
    };
  });
}

export async function orgDetail(orgId: string) {
  const d7 = ago(7 * DAY);
  const d30 = ago(30 * DAY);
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: {
      id: true, name: true, createdAt: true, status: true,
      emailClassification: true, allowedDomains: true, requestUpdateByEmail: true,
      deletionRequestedAt: true, deletionScheduledFor: true,
    },
  });
  if (!org) return null;

  const [members, admins, active7, active30, products, tasksByStatus, invitesSent, invitesAccepted, updateRequests, exportHistory, deletionHistory] =
    await Promise.all([
      prisma.user.count({ where: { organizationId: orgId } }),
      prisma.user.findMany({ where: { organizationId: orgId, role: "ADMIN" }, select: { name: true, email: true }, orderBy: { createdAt: "asc" } }),
      prisma.user.count({ where: { organizationId: orgId, lastSeenAt: { gte: d7 } } }),
      prisma.user.count({ where: { organizationId: orgId, lastSeenAt: { gte: d30 } } }),
      prisma.product.count({ where: { organizationId: orgId } }),
      prisma.task.groupBy({ by: ["status"], where: { organizationId: orgId }, _count: { _all: true } }),
      prisma.inviteLink.count({ where: { organizationId: orgId } }),
      prisma.inviteLink.count({ where: { organizationId: orgId, usedAt: { not: null } } }),
      prisma.updateRequest.count({ where: { organizationId: orgId } }).catch(() => 0),
      prisma.orgExportRecord.findMany({ where: { organizationId: orgId }, select: { byName: true, source: true, createdAt: true }, orderBy: { createdAt: "desc" }, take: 20 }).catch(() => []),
      prisma.orgDeletionRecord.findMany({ where: { organizationId: orgId }, select: { source: true, requestedByName: true, requestedAt: true, scheduledFor: true, cancelledAt: true, completedAt: true }, orderBy: { createdAt: "desc" }, take: 20 }).catch(() => []),
    ]);

  const statusCounts: Record<string, number> = {};
  for (const r of tasksByStatus as any[]) statusCounts[r.status] = r._count?._all ?? 0;

  return {
    id: org.id,
    name: org.name,
    createdAt: org.createdAt.toISOString(),
    status: org.status,
    members,
    activeMembers7: active7,
    activeMembers30: active30,
    admins, // name + email only (customer contact)
    products,
    tasksByStatus: statusCounts,
    invites: { sent: invitesSent, accepted: invitesAccepted },
    updateRequests,
    settings: {
      emailClassification: org.emailClassification,
      allowedDomainsSet: (org.allowedDomains || []).length > 0,
      requestUpdateByEmail: org.requestUpdateByEmail,
    },
    deletion: {
      requestedAt: org.deletionRequestedAt ? org.deletionRequestedAt.toISOString() : null,
      scheduledFor: org.deletionScheduledFor ? org.deletionScheduledFor.toISOString() : null,
    },
    exportHistory: (exportHistory as any[]).map((e) => ({ byName: e.byName, source: e.source, at: e.createdAt.toISOString() })),
    deletionHistory: (deletionHistory as any[]).map((d) => ({
      source: d.source,
      requestedByName: d.requestedByName,
      requestedAt: d.requestedAt ? new Date(d.requestedAt).toISOString() : null,
      scheduledFor: d.scheduledFor ? new Date(d.scheduledFor).toISOString() : null,
      cancelledAt: d.cancelledAt ? new Date(d.cancelledAt).toISOString() : null,
      completedAt: d.completedAt ? new Date(d.completedAt).toISOString() : null,
    })),
  };
}
