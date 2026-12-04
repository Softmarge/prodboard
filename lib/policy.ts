import { prisma } from "@/lib/db";
import { SessionUser } from "@/lib/auth";
import { canWrite, isAdmin } from "@/lib/api";

// Team-scoped write rights (security audit, Phase 1).
//
// Who may change a task or product:
//   - an admin: anything in the organisation;
//   - a manager (PM role or PM capability): only work that belongs to a team
//     they are an active member of, or a team they lead and that team's
//     sub-teams (all levels below it);
//   - nobody else, apart from the narrow owner/reviewer actions each route
//     already allows on tasks they own or review.
//
// Reading is not changed here. The pure rules live in lib/policyCore.ts so
// they can be unit tested without a database (tests/unit/policy.test.ts).

import { buildScope, inScope, type WriteScope } from "@/lib/policyCore";
export { buildScope, inScope, withDescendants, type WriteScope, type ScopeInput } from "@/lib/policyCore";

/** Load the write scope for a signed-in user. */
export async function writeScope(user: SessionUser): Promise<WriteScope> {
  if (isAdmin(user)) return { all: true };
  const [memberships, leads, teams] = await Promise.all([
    prisma.teamMembership.findMany({ where: { userId: user.uid, status: "active" }, select: { teamId: true } }),
    prisma.teamLead.findMany({ where: { userId: user.uid }, select: { teamId: true } }),
    prisma.team.findMany({ where: { organizationId: user.oid }, select: { id: true, parentTeamId: true } }),
  ]);
  return buildScope({
    admin: false,
    memberTeamIds: memberships.map((m: any) => m.teamId),
    ledTeamIds: leads.map((l: any) => l.teamId),
    teams,
  });
}

/** May this user change a task (edit, delete, approve, confirm, send back,
 *  assign, change status) as a manager? */
export async function canManageTask(user: SessionUser, task: { teamId: string | null }, scope?: WriteScope): Promise<boolean> {
  if (!canWrite(user)) return false;
  return inScope(scope ?? (await writeScope(user)), task.teamId);
}

/** May this user change a product (rename, reassign, decommission, add tasks)? */
export async function canManageProduct(user: SessionUser, product: { teamId: string | null }, scope?: WriteScope): Promise<boolean> {
  if (!canWrite(user)) return false;
  return inScope(scope ?? (await writeScope(user)), product.teamId);
}

/** The organisation's "General" team, created if it does not exist yet. */
export async function ensureGeneralTeam(orgId: string): Promise<string> {
  const found = await prisma.team.findFirst({ where: { organizationId: orgId, name: "General" }, orderBy: { createdAt: "asc" }, select: { id: true } });
  if (found) return found.id;
  const created = await prisma.team.create({ data: { name: "General", kind: "PRODUCT", organizationId: orgId }, select: { id: true } });
  return created.id;
}

/** The team new work from this user lands in: their primary active team, else
 *  any active team, else the organisation's General team. */
export async function defaultTeamId(user: SessionUser): Promise<string> {
  const rows = await prisma.teamMembership.findMany({
    where: { userId: user.uid, status: "active", team: { organizationId: user.oid } },
    select: { teamId: true, isPrimary: true },
  });
  const primary = rows.find((r: any) => r.isPrimary) || rows[0];
  if (primary) return primary.teamId;
  return ensureGeneralTeam(user.oid);
}

/** Give a new account an active, primary membership of General when it joined
 *  without a team, so it can work straight away. */
export async function joinGeneralIfTeamless(userId: string, orgId: string): Promise<void> {
  const has = await prisma.teamMembership.findFirst({ where: { userId, status: "active" }, select: { id: true } });
  if (has) return;
  const teamId = await ensureGeneralTeam(orgId);
  await prisma.teamMembership
    .create({ data: { userId, teamId, status: "active", isPrimary: true } })
    .catch(() => {});
}

export const OUT_OF_SCOPE = "This belongs to a team you are not in. Ask that team's lead or an admin.";
