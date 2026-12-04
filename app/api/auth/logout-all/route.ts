import { prisma } from "@/lib/db";
import { clearSession } from "@/lib/auth";
import { withAuth, json } from "@/lib/api";

export const runtime = "nodejs";

// Sign out of all devices: bump the session version so every token issued so
// far (this browser's included) stops working, then clear this browser's cookie.
export const POST = withAuth(async (user) => {
  await prisma.user.update({ where: { id: user.uid }, data: { sessionVersion: { increment: 1 } } });
  clearSession();
  return json({ ok: true });
});
