import { z } from "zod";
import { prisma } from "@/lib/db";
import { json, error } from "@/lib/api";
import { ownerBySetupToken } from "@/lib/ops/setup";
import { generateTotpSecret, totpQrDataUrl } from "@/lib/ops/totp";
import { encryptSecret } from "@/lib/ops/crypto";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ token: z.string().min(16) });

// Setup step 2: generate a TOTP secret, store it encrypted (not yet enrolled),
// and return the QR code and manual key for the authenticator app.
export async function POST(req: Request) {
  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return error("Invalid request.");
  }
  const owner = await ownerBySetupToken(data.token);
  if (!owner) return error("This setup link is invalid or has expired. Request a new one.", 400);
  if (!owner.passwordHash) return error("Set your password first.", 400);

  const secret = generateTotpSecret();
  await prisma.platformOwner.update({ where: { id: owner.id }, data: { totpSecretEnc: encryptSecret(secret) } });
  const qr = await totpQrDataUrl(owner.email, secret);
  return json({ ok: true, secret, qr });
}
