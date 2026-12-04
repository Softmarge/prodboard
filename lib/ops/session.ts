import { cookies } from "next/headers";
import { SignJWT, jwtVerify } from "jose";

// A ProdBoard Ops session is entirely separate from the tenant session: its own
// cookie, its own signing secret (OPS_AUTH_SECRET, never AUTH_SECRET), and its
// own lifetime rules (FRD F-OPS-AUTH-2). jose only, so this file is Edge-safe
// and can be imported by middleware.

export const OPS_SESSION_COOKIE = "ops_session";
export const OPS_PENDING_COOKIE = "ops_pending"; // password ok, awaiting TOTP

export const IDLE_MS = 30 * 60 * 1000; // idle timeout
export const ABS_MS = 12 * 60 * 60 * 1000; // absolute lifetime
export const STEPUP_MS = 5 * 60 * 1000; // a fresh TOTP is valid this long

export type OpsClaims = {
  sub: string; // PlatformOwner id
  email: string;
  abs: number; // absolute deadline (epoch ms); session dies at this point no matter what
  su?: number; // last step-up (epoch ms), for danger actions
};

function opsSecret(): Uint8Array {
  const s = process.env.OPS_AUTH_SECRET;
  if (!s || s.length < 16) throw new Error("OPS_AUTH_SECRET is not set (or too short).");
  return new TextEncoder().encode(s);
}

// Full session token. exp = now + idle timeout; re-issued on activity. The abs
// claim carries the hard 12h deadline across re-issues.
export async function createOpsToken(claims: OpsClaims): Promise<string> {
  return new SignJWT({ email: claims.email, abs: claims.abs, ...(claims.su ? { su: claims.su } : {}) })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(claims.sub)
    .setIssuedAt()
    .setExpirationTime(`${Math.floor(IDLE_MS / 1000)}s`)
    .sign(opsSecret());
}

export async function readOpsToken(token: string): Promise<OpsClaims | null> {
  try {
    const { payload } = await jwtVerify(token, opsSecret());
    const sub = typeof payload.sub === "string" ? payload.sub : null;
    const email = typeof payload.email === "string" ? payload.email : null;
    const abs = typeof payload.abs === "number" ? payload.abs : null;
    if (!sub || !email || !abs) return null;
    if (Date.now() > abs) return null; // absolute lifetime exceeded
    const su = typeof payload.su === "number" ? payload.su : undefined;
    return { sub, email, abs, su };
  } catch {
    return null;
  }
}

// Short-lived token between password and TOTP.
export async function createPendingToken(sub: string, email: string): Promise<string> {
  return new SignJWT({ email, stage: "totp" })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("5m")
    .sign(opsSecret());
}

export async function readPendingToken(token: string): Promise<{ sub: string; email: string } | null> {
  try {
    const { payload } = await jwtVerify(token, opsSecret());
    if (payload.stage !== "totp") return null;
    const sub = typeof payload.sub === "string" ? payload.sub : null;
    const email = typeof payload.email === "string" ? payload.email : null;
    if (!sub || !email) return null;
    return { sub, email };
  } catch {
    return null;
  }
}

// ---- Node-runtime cookie helpers (route handlers) ----

const COOKIE_BASE = {
  httpOnly: true,
  secure: process.env.NODE_ENV === "production",
  sameSite: "strict" as const,
  path: "/",
};

export async function setOpsSession(claims: OpsClaims) {
  const token = await createOpsToken(claims);
  cookies().set(OPS_SESSION_COOKIE, token, { ...COOKIE_BASE, maxAge: Math.floor(IDLE_MS / 1000) });
}

export function clearOpsSession() {
  cookies().set(OPS_SESSION_COOKIE, "", { ...COOKIE_BASE, maxAge: 0 });
}

export function getOpsCookie(): string | undefined {
  return cookies().get(OPS_SESSION_COOKIE)?.value;
}

export async function setPending(sub: string, email: string) {
  const token = await createPendingToken(sub, email);
  cookies().set(OPS_PENDING_COOKIE, token, { ...COOKIE_BASE, maxAge: 5 * 60 });
}

export function clearPending() {
  cookies().set(OPS_PENDING_COOKIE, "", { ...COOKIE_BASE, maxAge: 0 });
}

export function getPendingCookie(): string | undefined {
  return cookies().get(OPS_PENDING_COOKIE)?.value;
}
