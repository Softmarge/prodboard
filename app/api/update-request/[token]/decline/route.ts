import { prisma } from "@/lib/db";
import { json, error } from "@/lib/api";
import { normName } from "@/lib/owner";
import { rateLimit, tooMany, clientIp, LIMITS } from "@/lib/ratelimit";
import { findByToken } from "@/lib/updateRequest";

export const runtime = "nodejs";

// "Not now" to the onboarding offer: remember it so the offer is not shown again
// for a week. The saved email stays for future update requests.
export async function POST(req: Request, { params }: { params: { token: string } }) {
  const rl = await rateLimit("updreq", clientIp(req), LIMITS.verify);
  if (!rl.ok) return tooMany(rl.retryAfter);
  const r = await findByToken(params.token);
  if (!r || !r.respondedAt) return error("This link is not valid.", 404);
  const nameKey = normName(r.recipientName);
  if (nameKey) {
    await prisma.ownerContact.upsert({
      where: { organizationId_nameKey: { organizationId: r.organizationId, nameKey } },
      create: { organizationId: r.organizationId, nameKey, email: r.recipientEmail, onboardDeclinedAt: new Date() },
      update: { onboardDeclinedAt: new Date() },
    });
  }
  return json({ ok: true });
}
