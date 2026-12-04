import { NextResponse } from "next/server";
import { getSession, clearSession, SessionUser } from "./auth";
import { prisma } from "./db";
import { rateLimit, tooMany, LIMITS } from "./ratelimit";
import { sessionCurrent } from "./sessionCore";
export { sessionCurrent };

export type Handler = (ctx: {
  user: SessionUser;
  req: Request;
  params: Record<string, string>;
}) => Promise<Response> | Response;

export function json(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}

export function error(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

// The public origin the request actually came in on, for building links that go
// into emails and invites. Uses the forwarded host (what the browser hit) rather
// than new URL(req.url).origin, which on Vercel does not reliably reflect the
// public host, so a staging request was producing production links.
export function requestOrigin(req: Request): string {
  const host = req.headers.get("x-forwarded-host") || req.headers.get("host");
  if (host) {
    const proto = req.headers.get("x-forwarded-proto") || "https";
    return `${proto}://${host.split(",")[0].trim()}`;
  }
  return new URL(req.url).origin;
}

/** Require a signed-in user. */
export async function requireUser(): Promise<SessionUser | null> {
  return getSession();
}

/** Can this user write shared data (create/edit tasks & products)? True for an
 *  admin, a PM, or anyone granted the PM capability. */
export function canWrite(user: SessionUser): boolean {
  return user.role === "ADMIN" || user.role === "PM" || user.capPm === true;
}

/** Can this user see the whole organization (read-only is enough)? Admins and
 *  viewers can; so can anyone granted the viewer capability (viewAll). */
export function canViewAll(user: SessionUser): boolean {
  return user.role === "ADMIN" || user.role === "VIEWER" || user.viewAll === true;
}

/** Scoped to the products a PM manages (plus their own owned/reviewed tasks). */
export function canManageScoped(user: SessionUser): boolean {
  return user.role === "PM" || user.capPm === true;
}

/** Scoped to only the tasks this user owns or reviews, not the whole org. */
export function isOwnerScoped(user: SessionUser): boolean {
  return !canViewAll(user) && !canManageScoped(user);
}

/** Holds a task-owner or reviewer persona (by role or granted capability). */
export function isOwnerOrReviewer(user: SessionUser): boolean {
  return user.role === "TASK_OWNER" || user.role === "REVIEWER" || user.capOwner === true || user.capReviewer === true;
}

/** Admin-only actions (manage users, reassign products, delete). */
export function isAdmin(user: SessionUser): boolean {
  return user.role === "ADMIN";
}

// API paths that still work while the organisation is pending deletion.
const PENDING_OPEN_ANY = new Set(["/api/org/status"]);
const PENDING_OPEN_ADMIN = new Set(["/api/admin/org/export", "/api/admin/org/delete/cancel"]);

type AccountState = {
  lockedAt: Date | null;
  role: string;
  name: string;
  email: string;
  viewAll: boolean;
  capPm: boolean;
  capOwner: boolean;
  capReviewer: boolean;
  sessionVersion: number;
  organizationId: string;
  orgStatus: string;
  scheduledFor: Date | null;
};

// The user's lock, role, capabilities, session version and organisation status
// in a single round trip. Authorization uses these values, never the copies
// signed into the session token, so a role change or lock bites immediately.
async function accountState(uid: string): Promise<AccountState | null> {
  const rows = await prisma.$queryRaw<AccountState[]>`
    SELECT u."lockedAt" AS "lockedAt", u."role"::text AS "role", u."name" AS "name", u."email" AS "email",
           u."viewAll" AS "viewAll", u."capPm" AS "capPm", u."capOwner" AS "capOwner", u."capReviewer" AS "capReviewer",
           u."sessionVersion" AS "sessionVersion", u."organizationId" AS "organizationId",
           o."status" AS "orgStatus", o."deletionScheduledFor" AS "scheduledFor"
    FROM "User" u JOIN "Organization" o ON o."id" = u."organizationId"
    WHERE u."id" = ${uid}
    LIMIT 1`;
  return rows[0] ?? null;
}

/** The signed-in user with role, capabilities, name and email as they are in
 *  the database now (the token only proves identity). Null when there is no
 *  valid session, the account is gone, or the session was revoked. */
export async function currentUser(): Promise<{ user: SessionUser; acct: AccountState } | null> {
  const tokenUser = await getSession();
  if (!tokenUser) return null;
  const acct = await accountState(tokenUser.uid);
  if (!acct || acct.organizationId !== tokenUser.oid || !sessionCurrent(tokenUser.sv, acct.sessionVersion)) return null;
  const user: SessionUser = {
    uid: tokenUser.uid,
    oid: acct.organizationId,
    role: acct.role as SessionUser["role"],
    name: acct.name,
    email: acct.email,
    viewAll: acct.viewAll === true,
    capPm: acct.capPm === true,
    capOwner: acct.capOwner === true,
    capReviewer: acct.capReviewer === true,
    sv: acct.sessionVersion,
  };
  return { user, acct };
}

/** Wrap a route handler with auth; passes the session user through. */
export function withAuth(
  handler: (user: SessionUser, req: Request, params: Record<string, string>) => Promise<Response> | Response,
) {
  return async (req: Request, context: { params?: Record<string, string> }) => {
    if (!(await getSession())) return error("Not signed in", 401);
    // One query per request for the account and its organisation's status.
    const cur = await currentUser();
    // The account no longer exists (deleted with its organisation), or this
    // session was revoked: clear the cookie rather than carry on.
    if (!cur) {
      clearSession();
      return NextResponse.json({ error: "Your session has ended. Please sign in again.", signedOut: true }, { status: 401 });
    }
    const { user, acct } = cur;
    // A locked account is blocked from everything, checked per request so a lock
    // takes effect on the user's very next action. The client's ping poll turns
    // the 403 into the locked screen for an idle tab.
    if (acct.lockedAt) return NextResponse.json({ error: "This account has been locked.", locked: true }, { status: 403 });
    // An organisation pending deletion is locked for everyone (FR-11). Only the
    // status endpoint (any member) and export/cancel (admins, by their current
    // role in the database) stay open. The client turns 423 into the locked screen.
    if (acct.orgStatus !== "ACTIVE") {
      const path = new URL(req.url).pathname;
      const open = PENDING_OPEN_ANY.has(path) || (PENDING_OPEN_ADMIN.has(path) && acct.role === "ADMIN");
      if (!open) {
        return NextResponse.json(
          { error: "This workspace is scheduled for deletion.", pendingDeletion: true, scheduledFor: acct.scheduledFor ? acct.scheduledFor.toISOString() : null },
          { status: 423 },
        );
      }
    }
    // Safety-net cap on writes per user. Reads (polled often) are left uncounted.
    if (req.method && req.method !== "GET" && req.method !== "HEAD") {
      const rl = await rateLimit("api", user.uid, LIMITS.api);
      if (!rl.ok) return tooMany(rl.retryAfter, "You are doing that too fast. Give it a moment and try again.");
    }
    return handler(user, req, context?.params ?? {});
  };
}
