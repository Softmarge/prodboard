import { withAuth, json, error } from "@/lib/api";
import { dbUser, orgDeletionStatus } from "@/lib/orgDeletion";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Any member: the organisation's deletion state, for the locked-workspace
// screen and the Danger zone banner. Open while pending.
export const GET = withAuth(async (user) => {
  const [s, me] = await Promise.all([orgDeletionStatus(user.oid), dbUser(user.uid)]);
  if (!s) return error("Organisation not found.", 404);
  return json({
    status: s.status,
    orgName: s.orgName,
    scheduledFor: s.scheduledFor ? s.scheduledFor.toISOString() : null,
    requestedAt: s.requestedAt ? s.requestedAt.toISOString() : null,
    requestedByName: s.requestedByName,
    admins: s.admins,
    isAdmin: me?.role === "ADMIN",
  });
});
