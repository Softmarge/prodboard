import { z } from "zod";
import { prisma } from "@/lib/db";
import { json, error } from "@/lib/api";
import { hashPassword } from "@/lib/auth";
import { ownerBySetupToken } from "@/lib/ops/setup";
import { verifyTotp, generateRecoveryCodes } from "@/lib/ops/totp";
import { decryptSecret } from "@/lib/ops/crypto";
import { setOpsSession, clearPending, ABS_MS } from "@/lib/ops/session";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ token: z.string().min(16), code: z.string().regex(/^\d{6}$/) });

// Setup step 3: confirm the authenticator code, finish enrolment, generate the
// recovery codes (shown once), and sign the owner in.
export async function POST(req: Request) {
  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return error("Enter the 6-digit code from your authenticator app.");
  }
  const owner = await ownerBySetupToken(data.token);
  if (!owner) return error("This setup link is invalid or has expired. Request a new one.", 400);
  if (!owner.passwordHash || !owner.totpSecretEnc) return error("Finish the earlier setup steps first.", 400);

  const secret = decryptSecret(owner.totpSecretEnc);
  const res = verifyTotp(data.code, secret, null);
  if (!res) return error("That code is not right. Check your authenticator and try again.");

  const codes = generateRecoveryCodes();
  const hashes = await Promise.all(codes.map((c) => hashPassword(c)));

  await prisma.$transaction([
    prisma.platformOwner.update({
      where: { id: owner.id },
      data: { totpEnrolledAt: new Date(), totpLastStep: res.step, setupTokenHash: null, setupTokenExpiresAt: null, lastSignInAt: new Date() },
    }),
    prisma.ownerRecoveryCode.deleteMany({ where: { ownerId: owner.id } }),
    prisma.ownerRecoveryCode.createMany({ data: hashes.map((codeHash) => ({ ownerId: owner.id, codeHash })) }),
  ]);

  const now = Date.now();
  await setOpsSession({ sub: owner.id, email: owner.email, abs: now + ABS_MS, su: now });
  clearPending();
  await audit({ ownerId: owner.id, action: "setup_complete", req });
  return json({ ok: true, recoveryCodes: codes });
}
