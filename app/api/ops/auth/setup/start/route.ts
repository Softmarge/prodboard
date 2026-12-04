import { z } from "zod";
import { prisma } from "@/lib/db";
import { json, error, requestOrigin } from "@/lib/api";
import { rateLimit, tooMany, clientIp } from "@/lib/ratelimit";
import { sendEmail, emailConfigured } from "@/lib/email";
import { brandedEmail } from "@/lib/emailTemplate";
import { isAllowlisted } from "@/lib/ops/allowlist";
import { sha256hex, randomToken } from "@/lib/ops/crypto";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ email: z.string().email().max(200) });

// Generic response: never reveal whether an email is an eligible owner.
const GENERIC = { ok: true, message: "If that address is eligible, a setup link has been sent to it." };

// First-time setup: an allowlisted email with no enrolled owner gets a single-use
// link (30 min). Non-allowlisted or already-enrolled emails get the same generic
// reply, so the allowlist cannot be probed (FRD F-OPS-AUTH-1, F-OPS-AUTH-3).
export async function POST(req: Request) {
  const rl = await rateLimit("ops-setup", clientIp(req), { limit: 6, windowMs: 60 * 60_000 });
  if (!rl.ok) return tooMany(rl.retryAfter, "Too many setup attempts. Please wait and try again.");

  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return error("Enter a valid email.");
  }
  const email = data.email.trim().toLowerCase();
  if (!emailConfigured()) return error("Email is not configured on the server.", 503);

  if (!isAllowlisted(email)) {
    await audit({ action: "setup_start_rejected", targetType: "email", targetId: email, req });
    return json(GENERIC);
  }

  const existing = await prisma.platformOwner.findUnique({ where: { email }, select: { id: true, totpEnrolledAt: true } });
  if (existing?.totpEnrolledAt) {
    // Already set up; do not send a setup link (use sign-in / break-glass instead).
    await audit({ ownerId: existing.id, action: "setup_start_already_enrolled", req });
    return json(GENERIC);
  }

  const token = randomToken(32);
  const setupTokenHash = sha256hex(token);
  const setupTokenExpiresAt = new Date(Date.now() + 30 * 60_000);
  const owner = await prisma.platformOwner.upsert({
    where: { email },
    update: { setupTokenHash, setupTokenExpiresAt },
    create: { email, setupTokenHash, setupTokenExpiresAt },
  });

  const origin = requestOrigin(req);
  const link = `${origin}/ops/setup/${token}`;
  await sendEmail({
    to: email,
    subject: "Set up your ProdBoard Ops account",
    html: brandedEmail({
      origin,
      heading: "Set up ProdBoard Ops",
      intro: "Use the button below to set your password and enrol an authenticator app. The link expires in 30 minutes and can be used once.",
      button: { url: link, label: "Start setup" },
      outro: "If you did not expect this, you can ignore this email.",
    }),
    text: `Set up ProdBoard Ops: ${link} (expires in 30 minutes).`,
  });
  await audit({ ownerId: owner.id, action: "setup_start", req });
  return json(GENERIC);
}
