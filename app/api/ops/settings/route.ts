import { withOwner, ojson } from "@/lib/ops/api";
import { prisma } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withOwner(async (owner) => {
  const rec = await prisma.platformOwner.findUnique({ where: { id: owner.id }, select: { email: true, totpEnrolledAt: true, lastSignInAt: true } });
  const recoveryRemaining = await prisma.ownerRecoveryCode.count({ where: { ownerId: owner.id, usedAt: null } });
  return ojson({
    email: rec?.email ?? owner.email,
    enrolledAt: rec?.totpEnrolledAt ? rec.totpEnrolledAt.toISOString() : null,
    lastSignInAt: rec?.lastSignInAt ? rec.lastSignInAt.toISOString() : null,
    recoveryRemaining,
  });
});
