import { prisma } from "@/lib/db";
import { sha256hex } from "./crypto";

// Resolve a first-time-setup token to its owner, if valid and unexpired.
export async function ownerBySetupToken(token: string) {
  if (!token || token.length < 16) return null;
  const owner = await prisma.platformOwner.findFirst({
    where: { setupTokenHash: sha256hex(token) },
    select: { id: true, email: true, passwordHash: true, totpSecretEnc: true, totpEnrolledAt: true, setupTokenExpiresAt: true },
  });
  if (!owner || !owner.setupTokenExpiresAt || owner.setupTokenExpiresAt < new Date()) return null;
  return owner;
}
