import { z } from "zod";
import { prisma } from "@/lib/db";
import { json, error } from "@/lib/api";
import { verifyPassword } from "@/lib/auth";
import { rateLimit } from "@/lib/ratelimit";
import { getPendingCookie, readPendingToken, setOpsSession, clearPending, ABS_MS } from "@/lib/ops/session";
import { verifyTotp, normalizeRecovery } from "@/lib/ops/totp";
import { decryptSecret } from "@/lib/ops/crypto";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ code: z.string().max(20).optional(), recoveryCode: z.string().max(40).optional() });
const MAX_TOTP = 5; // wrong codes in 10 minutes -> lock

async function lockIfExhausted(ownerId: string): Promise<boolean> {
  const rl = await rateLimit("ops-totp", ownerId, { limit: MAX_TOTP, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    await prisma.platformOwner.update({ where: { id: ownerId }, data: { lockedUntil: new Date(Date.now() + 15 * 60_000) } });
    return true;
  }
  return false;
}

// Second factor: a TOTP code, or a single-use recovery code. Completes sign-in.
export async function POST(req: Request) {
  const token = getPendingCookie();
  const pending = token ? await readPendingToken(token) : null;
  if (!pending) return error("Start again from the sign-in screen.", 440);

  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return error("Enter your authenticator code.");
  }

  const owner = await prisma.platformOwner.findUnique({
    where: { id: pending.sub },
    select: { id: true, email: true, totpSecretEnc: true, totpLastStep: true, lockedUntil: true },
  });
  if (!owner || !owner.totpSecretEnc) return error("Start again from the sign-in screen.", 440);
  if (owner.lockedUntil && owner.lockedUntil > new Date()) return error("This account is temporarily locked. Try again later.", 423);

  const signIn = async (via: string) => {
    const now = Date.now();
    await prisma.platformOwner.update({ where: { id: owner.id }, data: { lastSignInAt: new Date(), lockedUntil: null } });
    await setOpsSession({ sub: owner.id, email: owner.email, abs: now + ABS_MS, su: now });
    clearPending();
    await audit({ ownerId: owner.id, action: "signin_success", reason: via, req });
    return json({ ok: true });
  };

  // Recovery code path.
  const recovery = data.recoveryCode ? normalizeRecovery(data.recoveryCode) : "";
  if (recovery) {
    const codes = await prisma.ownerRecoveryCode.findMany({ where: { ownerId: owner.id, usedAt: null } });
    for (const c of codes) {
      if (await verifyPassword(recovery, c.codeHash)) {
        await prisma.ownerRecoveryCode.update({ where: { id: c.id }, data: { usedAt: new Date() } });
        await audit({ ownerId: owner.id, action: "recovery_code_used", req });
        return signIn("recovery_code");
      }
    }
    const locked = await lockIfExhausted(owner.id);
    await audit({ ownerId: owner.id, action: "recovery_code_failed", req });
    return error(locked ? "Too many attempts. This account is now locked for a while." : "That recovery code is not valid.", locked ? 423 : 401);
  }

  // Authenticator code path.
  if (!data.code || !/^\d{6}$/.test(data.code)) return error("Enter the 6-digit code from your authenticator app.");
  const secret = decryptSecret(owner.totpSecretEnc);
  const res = verifyTotp(data.code, secret, owner.totpLastStep);
  if (!res) {
    const locked = await lockIfExhausted(owner.id);
    await audit({ ownerId: owner.id, action: "signin_totp_failed", req });
    return error(locked ? "Too many attempts. This account is now locked for a while." : "That code is not right.", locked ? 423 : 401);
  }
  await prisma.platformOwner.update({ where: { id: owner.id }, data: { totpLastStep: res.step } });
  return signIn("totp");
}
