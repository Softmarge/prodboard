import { z } from "zod";
import { prisma } from "@/lib/db";
import { json, error } from "@/lib/api";
import { getOpsCookie, readOpsToken, setOpsSession } from "@/lib/ops/session";
import { isAllowlisted } from "@/lib/ops/allowlist";
import { verifyTotp } from "@/lib/ops/totp";
import { decryptSecret } from "@/lib/ops/crypto";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ code: z.string().regex(/^\d{6}$/) });

// Re-verify the authenticator within a live session, to unlock danger-zone
// actions, owner-security changes and audit export for the next 5 minutes.
export async function POST(req: Request) {
  const token = getOpsCookie();
  const claims = token ? await readOpsToken(token) : null;
  if (!claims || !isAllowlisted(claims.email)) return error("Not signed in to Ops.", 401);

  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return error("Enter the 6-digit code from your authenticator app.");
  }
  const owner = await prisma.platformOwner.findUnique({ where: { id: claims.sub }, select: { id: true, email: true, totpSecretEnc: true, totpLastStep: true, lockedUntil: true } });
  if (!owner || !owner.totpSecretEnc) return error("Not signed in to Ops.", 401);
  if (owner.lockedUntil && owner.lockedUntil > new Date()) return error("This account is temporarily locked.", 423);

  const res = verifyTotp(data.code, decryptSecret(owner.totpSecretEnc), owner.totpLastStep);
  if (!res) {
    await audit({ ownerId: owner.id, action: "stepup_failed", req });
    return error("That code is not right.", 401);
  }
  await prisma.platformOwner.update({ where: { id: owner.id }, data: { totpLastStep: res.step } });
  await setOpsSession({ sub: owner.id, email: owner.email, abs: claims.abs, su: Date.now() });
  await audit({ ownerId: owner.id, action: "stepup_ok", req });
  return json({ ok: true });
}
