import { NextResponse } from "next/server";
import { prisma } from "@/lib/db";
import { getOpsCookie, readOpsToken, setOpsSession, STEPUP_MS, type OpsClaims } from "./session";
import { isAllowlisted } from "./allowlist";

export type Owner = { id: string; email: string; stepUpAt?: number };

export function ojson(data: unknown, status = 200) {
  return NextResponse.json(data, { status });
}
export function oerror(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status });
}

type AuthResult = { owner?: Owner; claims?: OpsClaims; reason?: string };

// Validate the Ops session: a valid token, still on the allowlist, backed by an
// enrolled, unlocked PlatformOwner record. Allowlist removal and locks take
// effect on the next request.
async function authOwner(): Promise<AuthResult> {
  const token = getOpsCookie();
  if (!token) return { reason: "no-session" };
  const claims = await readOpsToken(token);
  if (!claims) return { reason: "invalid" };
  if (!isAllowlisted(claims.email)) return { reason: "not-allowlisted" };
  const rec = await prisma.platformOwner.findUnique({
    where: { id: claims.sub },
    select: { id: true, email: true, totpEnrolledAt: true, lockedUntil: true },
  });
  if (!rec || !rec.totpEnrolledAt) return { reason: "no-owner" };
  if (rec.lockedUntil && rec.lockedUntil > new Date()) return { reason: "locked" };
  return { owner: { id: rec.id, email: rec.email, stepUpAt: claims.su }, claims };
}

// For server components (pages): read + validate, no cookie re-issue.
export async function currentOwner(): Promise<Owner | null> {
  const { owner } = await authOwner();
  return owner ?? null;
}

// Wrap an Ops API handler: require a valid owner session; extend the idle window.
export function withOwner(
  handler: (owner: Owner, req: Request, params: Record<string, string>) => Promise<Response> | Response,
) {
  return async (req: Request, context: { params?: Record<string, string> }) => {
    const { owner, claims } = await authOwner();
    if (!owner || !claims) return oerror("Not signed in to Ops.", 401);
    await setOpsSession({ sub: owner.id, email: owner.email, abs: claims.abs, su: claims.su });
    return handler(owner, req, context?.params ?? {});
  };
}

// Like withOwner, but also require a fresh step-up TOTP (FRD F-OPS-2FA-3):
// danger-zone actions, owner-security changes, and audit-log export.
export function withOwnerStepUp(
  handler: (owner: Owner, req: Request, params: Record<string, string>) => Promise<Response> | Response,
) {
  return async (req: Request, context: { params?: Record<string, string> }) => {
    const { owner, claims } = await authOwner();
    if (!owner || !claims) return oerror("Not signed in to Ops.", 401);
    if (!owner.stepUpAt || Date.now() - owner.stepUpAt > STEPUP_MS) {
      return NextResponse.json({ error: "Re-enter your authenticator code to continue.", stepUp: true }, { status: 401 });
    }
    await setOpsSession({ sub: owner.id, email: owner.email, abs: claims.abs, su: claims.su });
    return handler(owner, req, context?.params ?? {});
  };
}
