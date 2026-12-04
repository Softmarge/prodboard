import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { getSession } from "@/lib/auth";
import { currentUser } from "@/lib/api";
import { prisma } from "@/lib/db";
import Dashboard from "@/app/components/Dashboard";
import StagingGate from "@/app/components/StagingGate";
import LockedOut from "@/app/components/LockedOut";
import ChangeEmailRequired from "@/app/components/ChangeEmailRequired";
import OrgPendingDeletion from "@/app/components/OrgPendingDeletion";
import { orgDeletionStatus, opsEmail } from "@/lib/orgDeletion";
import { stagingGateOn, stagingUnlockToken, STAGING_COOKIE } from "@/lib/staging";

export const dynamic = "force-dynamic";

export default async function DashboardPage() {
  // Identity from the token; role, capabilities, name and email from the
  // database. A revoked or outdated session is cleared and sent to sign-in.
  if (!(await getSession())) redirect("/login");
  const cur = await currentUser();
  if (!cur) redirect("/api/auth/logout");
  const user = cur.user;

  // On staging, every user sees the test-environment banner and must enter the
  // staging passcode (held only in server env, emailed to admins on request) to
  // get in. Production leaves NEXT_PUBLIC_APP_ENV unset, so this is a no-op there.
  // Before a passcode is configured, admins are let through so they are never
  // locked out while setting it up.
  if (stagingGateOn()) {
    const token = stagingUnlockToken();
    const unlocked = !!token && cookies().get(STAGING_COOKIE)?.value === token;
    const adminFallback = !token && user.role === "ADMIN";
    if (!unlocked && !adminFallback) return <StagingGate hasPasscode={!!token} />;
  }

  // A locked account can't use the app.
  const acct = await prisma.user.findUnique({ where: { id: user.uid }, select: { lockedAt: true, mustChangeEmail: true, role: true, organization: { select: { status: true } } } });
  // The account no longer exists (its organisation was deleted): clear the
  // stale session cookie and go to sign-in.
  if (!acct) redirect("/api/auth/logout");
  if (acct.lockedAt) return <LockedOut />;
  // The organisation is pending deletion: everyone sees the locked screen.
  if (acct.organization.status !== "ACTIVE") {
    const s = await orgDeletionStatus(user.oid);
    if (s?.scheduledFor) {
      return (
        <OrgPendingDeletion
          orgName={s.orgName}
          scheduledFor={s.scheduledFor.toISOString()}
          requestedAt={s.requestedAt ? s.requestedAt.toISOString() : null}
          requestedByName={s.requestedByName}
          admins={s.admins}
          isAdmin={acct.role === "ADMIN"}
          supportEmail={opsEmail()}
        />
      );
    }
  }
  if (acct.mustChangeEmail) return <ChangeEmailRequired email={user.email} />;

  const leadRows = await prisma.teamLead.findMany({ where: { userId: user.uid }, select: { teamId: true } });
  // Teams this person may change work in (null = all, for admins). The server
  // enforces the same rule; this only hides buttons that would be refused.
  const { writeScope } = await import("@/lib/policy");
  const scope = await writeScope(user);
  const writeTeamIds = scope.all ? null : Array.from(scope.teamIds);

  return (
    <Dashboard
      me={{ id: user.uid, name: user.name, email: user.email, role: user.role, viewAll: user.viewAll === true, capPm: user.capPm === true, capOwner: user.capOwner === true, capReviewer: user.capReviewer === true, leadTeamIds: leadRows.map((r: any) => r.teamId), writeTeamIds }}
    />
  );
}
