import { withOwnerStepUp, ojson } from "@/lib/ops/api";
import { prisma } from "@/lib/db";
import { hashPassword } from "@/lib/auth";
import { generateRecoveryCodes } from "@/lib/ops/totp";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Regenerate the recovery-code set (step-up required). Invalidates the old set.
export const POST = withOwnerStepUp(async (owner, req) => {
  const codes = generateRecoveryCodes();
  const hashes = await Promise.all(codes.map((c) => hashPassword(c)));
  await prisma.$transaction([
    prisma.ownerRecoveryCode.deleteMany({ where: { ownerId: owner.id } }),
    prisma.ownerRecoveryCode.createMany({ data: hashes.map((codeHash) => ({ ownerId: owner.id, codeHash })) }),
  ]);
  await audit({ ownerId: owner.id, action: "recovery_regenerated", req });
  return ojson({ ok: true, recoveryCodes: codes });
});
