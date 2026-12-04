// Resend's API base. Overridable only so tests can point at a local stub.
const RESEND_API = (process.env.RESEND_API_URL || "https://api.resend.com").replace(/\/$/, "");

// Minimal email sender. Uses Resend (https://resend.com) when configured.
// If RESEND_API_KEY / EMAIL_FROM are not set, it is a no-op that returns false,
// so flows that depend on email degrade safely instead of crashing.
export async function sendEmail(opts: { to: string; subject: string; html: string; text?: string }): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!key || !from) {
    console.warn("[email] not configured (RESEND_API_KEY / EMAIL_FROM missing); skipping send to", opts.to);
    return false;
  }
  try {
    const res = await fetch(`${RESEND_API}/emails`, {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      // A plaintext part alongside the HTML improves spam scores and accessibility.
      body: JSON.stringify({ from, to: opts.to, subject: opts.subject, html: opts.html, ...(opts.text ? { text: opts.text } : {}) }),
    });
    if (!res.ok) {
      console.warn("[email] send failed", res.status, await res.text().catch(() => ""));
      return false;
    }
    return true;
  } catch (e) {
    console.warn("[email] send error", e);
    return false;
  }
}

export function emailConfigured(): boolean {
  return !!(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

// Send several separate emails in one call (Resend batch API, up to 100 per
// call), so fan-out to a whole organisation does not trip Resend's per-second
// rate limit or a serverless timeout. Each recipient gets their own message;
// addresses are never shared between recipients. Returns false if any chunk
// failed or email is not configured.
export async function sendEmailBatch(messages: { to: string; subject: string; html: string; text?: string }[]): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  const from = process.env.EMAIL_FROM;
  if (!messages.length) return true;
  if (!key || !from) {
    console.warn("[email] not configured (RESEND_API_KEY / EMAIL_FROM missing); skipping batch of", messages.length);
    return false;
  }
  let ok = true;
  for (let i = 0; i < messages.length; i += 100) {
    const chunk = messages.slice(i, i + 100).map((m) => ({ from, to: m.to, subject: m.subject, html: m.html, ...(m.text ? { text: m.text } : {}) }));
    try {
      const res = await fetch(`${RESEND_API}/emails/batch`, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(chunk),
      });
      if (!res.ok) {
        console.warn("[email] batch send failed", res.status, await res.text().catch(() => ""));
        ok = false;
      }
    } catch (e) {
      console.warn("[email] batch send error", e);
      ok = false;
    }
  }
  return ok;
}
