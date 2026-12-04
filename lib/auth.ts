import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";
import bcrypt from "bcryptjs";

export const SESSION_COOKIE = "pdt_session";
const MAX_AGE = 60 * 60 * 24 * 7; // 7 days

export type Role = "ADMIN" | "PM" | "VIEWER" | "TASK_OWNER" | "REVIEWER";

export type SessionUser = {
  uid: string;
  oid: string; // organizationId
  role: Role;
  name: string;
  email: string;
  // Additive capabilities granted on top of the primary role (ADMIN implies all).
  viewAll?: boolean; // also a Viewer
  capPm?: boolean; // also a PM (can manage)
  capOwner?: boolean; // also a Task owner
  capReviewer?: boolean; // also a Reviewer
  // Session version: must equal User.sessionVersion or the session is revoked.
  // Tokens issued before this field existed carry none and are refused once.
  sv?: number;
};

function secret(): Uint8Array {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 16) {
    throw new Error("AUTH_SECRET is not set (or too short). Set it in your environment.");
  }
  return new TextEncoder().encode(s);
}

export async function hashPassword(pw: string): Promise<string> {
  return bcrypt.hash(pw, 10);
}

export async function verifyPassword(pw: string, hash: string): Promise<boolean> {
  return bcrypt.compare(pw, hash);
}

export async function createToken(user: SessionUser): Promise<string> {
  return new SignJWT({ ...user })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE}s`)
    .sign(secret());
}

export async function readToken(token: string): Promise<SessionUser | null> {
  try {
    const { payload } = await jwtVerify(token, secret());
    const { uid, oid, role, name, email, viewAll, capPm, capOwner, capReviewer, sv } = payload as Record<string, unknown>;
    if (typeof uid !== "string" || typeof oid !== "string") return null;
    return {
      uid,
      oid,
      role: role as SessionUser["role"],
      name: String(name ?? ""),
      email: String(email ?? ""),
      viewAll: viewAll === true,
      capPm: capPm === true,
      capOwner: capOwner === true,
      capReviewer: capReviewer === true,
      sv: typeof sv === "number" ? sv : undefined,
    };
  } catch {
    return null;
  }
}

// Server-component / route-handler helpers (Node runtime) --------------------
export async function setSession(user: SessionUser) {
  const token = await createToken(user);
  cookies().set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: MAX_AGE,
  });
}

export function clearSession() {
  cookies().set(SESSION_COOKIE, "", { httpOnly: true, path: "/", maxAge: 0 });
}

export async function getSession(): Promise<SessionUser | null> {
  const token = cookies().get(SESSION_COOKIE)?.value;
  if (!token) return null;
  return readToken(token);
}

// Build the session payload from the account row as stored now, so a fresh
// token never carries a stale role, capability or session version.
export type AccountRow = {
  id: string;
  organizationId: string;
  role: Role | string;
  name: string;
  email: string;
  viewAll?: boolean | null;
  capPm?: boolean | null;
  capOwner?: boolean | null;
  capReviewer?: boolean | null;
  sessionVersion?: number | null;
};

export function sessionFromAccount(u: AccountRow): SessionUser {
  return {
    uid: u.id,
    oid: u.organizationId,
    role: u.role as Role,
    name: u.name,
    email: u.email,
    viewAll: u.viewAll === true,
    capPm: u.capPm === true,
    capOwner: u.capOwner === true,
    capReviewer: u.capReviewer === true,
    sv: typeof u.sessionVersion === "number" ? u.sessionVersion : 0,
  };
}
