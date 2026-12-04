import { z } from "zod";
import { prisma } from "@/lib/db";
import { json, error } from "@/lib/api";
import { verifyPassword } from "@/lib/auth";
import { rateLimit, tooMany, clientIp } from "@/lib/ratelimit";
import { isAllowlisted } from "@/lib/ops/allowlist";
import { setPending } from "@/lib/ops/session";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ email: z.string().email().max(200), password: z.string().max(200) });
const INVALID = "Invalid credentials.";
const MAX_FAILURES = 10;

export async function POST(req: Request) {
  const ip = clientIp(req);
  const ipRl = await rateLimit("ops-login-ip", ip, { limit: 40, windowMs: 15 * 60_000 });
  if (!ipRl.ok) return tooMany(ipRl.retryAfter, "Too many attempts. Please wait and try again.");

  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return error(INVALID, 401);
  }
  const email = data.email.trim().toLowerCase();

  const pairRl = await rateLimit("ops-login", `${ip}:${email}`, { limit: MAX_FAILURES, windowMs: 15 * 60_000 });
  if (!pairRl.ok) return tooMany(pairRl.retryAfter, "Too many attempts for this account. Please wait and try again.");

  // Same generic failure whether or not the email is an owner (no enumeration).
  const owner = isAllowlisted(email)
    ? await prisma.platformOwner.findUnique({ where: { email }, select: { id: true, email: true, passwordHash: true, totpEnrolledAt: true, lockedUntil: true } })
    : null;

  const ok = owner?.passwordHash ? await verifyPassword(data.password, owner.passwordHash) : false;
  if (!owner || !owner.totpEnrolledAt || !ok) {
    if (owner) await audit({ ownerId: owner.id, action: "signin_password_failed", req });
    else await audit({ action: "signin_rejected", targetType: "email", targetId: email, req });
    return error(INVALID, 401);
  }
  if (owner.lockedUntil && owner.lockedUntil > new Date()) {
    await audit({ ownerId: owner.id, action: "signin_blocked_locked", req });
    return error("This account is temporarily locked. Try again later.", 423);
  }

  // Password good: move to the TOTP step.
  await setPending(owner.id, owner.email);
  await audit({ ownerId: owner.id, action: "signin_password_ok", req });
  return json({ ok: true, totpRequired: true });
}
