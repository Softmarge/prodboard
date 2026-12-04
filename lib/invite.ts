import crypto from "crypto";
import { prisma } from "@/lib/db";

export type InviteRole = "PM" | "VIEWER" | "TASK_OWNER" | "REVIEWER";

export function newInviteToken() {
  return crypto.randomBytes(18).toString("base64url");
}

export type ResolvedInvite = {
  linkId: string | null; // always set (legacy org-wide tokens were retired)
  org: { id: string; name: string };
  role: InviteRole; // pinned by the link; the invitee cannot change it
  firstName: string | null;
  surname: string | null;
  linkName: string | null; // existing owner/reviewer label to link the new account to
  teamId: string | null; // team the invitee joins on signup (optional)
  teamName: string | null; // that team's name, for display on the signup page
  named: boolean; // a name was prefilled
  used: boolean; // already consumed: every link works once
  expired: boolean; // past its expiry (7 days from creation)
  closed: boolean; // the organisation is pending deletion and takes no new members
};

// How long a new invite link stays usable.
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

// Resolve an invite token to its organization plus whatever the creator pinned.
// Every link pins a role (Manager when none was stored), works once and
// expires. The legacy organisation-wide token is no longer accepted.
export async function resolveInvite(token: string): Promise<ResolvedInvite | null> {
  const link = await prisma.inviteLink.findUnique({
    where: { token },
    include: { organization: true, team: true },
  });
  if (link) {
    // A link pins a non-admin role; a link stored without one means Manager.
    const role: InviteRole =
      link.role === "VIEWER" || link.role === "PM" || link.role === "TASK_OWNER" || link.role === "REVIEWER"
        ? (link.role as InviteRole)
        : "PM";
    const firstName = link.firstName || null;
    const surname = link.surname || null;
    return {
      linkId: link.id,
      org: { id: link.organization.id, name: link.organization.name },
      role,
      firstName,
      surname,
      linkName: link.linkName || null,
      teamId: link.teamId || null,
      teamName: link.team?.name || null,
      named: !!(firstName || surname),
      used: !!link.usedAt,
      expired: (link.expiresAt ?? new Date(link.createdAt.getTime() + INVITE_TTL_MS)).getTime() < Date.now(),
      closed: link.organization.status !== "ACTIVE",
    };
  }
  return null;
}

// Mark a link consumed so it cannot be reused.
export async function markInviteUsed(linkId: string) {
  await prisma.inviteLink.update({ where: { id: linkId }, data: { usedAt: new Date() } }).catch(() => {});
}

export const INVITE_CLOSED_MESSAGE = "This workspace is no longer accepting members.";

export const INVITE_EXPIRED_MESSAGE = "This invite link has expired. Ask your colleague for a fresh one.";

export const INVITE_USED_MESSAGE = "This invite link has already been used. Ask your colleague for a fresh one.";

// Create a fresh invite link carrying optional role and optional prefilled name.
export async function createInviteLink(
  organizationId: string,
  opts: { role: InviteRole; firstName?: string | null; surname?: string | null; linkName?: string | null; teamId?: string | null }
) {
  return prisma.inviteLink.create({
    data: {
      organizationId,
      token: newInviteToken(),
      role: opts.role,
      expiresAt: new Date(Date.now() + INVITE_TTL_MS),
      firstName: opts.firstName?.trim() || null,
      surname: opts.surname?.trim() || null,
      linkName: opts.linkName?.trim() || null,
      teamId: opts.teamId || null,
    },
  });
}
