import crypto from "crypto";

// Is the caller the external scheduler? A shared secret in CRON_SECRET, passed
// either as ?key=... or an Authorization: Bearer header. Compared in constant
// time. False when CRON_SECRET is unset, so an unconfigured endpoint is closed.
export function cronAuthorized(req: Request): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const key = new URL(req.url).searchParams.get("key");
  const auth = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "");
  return safeEqual(key || "", secret) || safeEqual(auth, secret);
}

export function cronConfigured(): boolean {
  return !!process.env.CRON_SECRET;
}

function safeEqual(a: string, b: string): boolean {
  if (!a || !b) return false;
  const ha = crypto.createHash("sha256").update(a).digest();
  const hb = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}
