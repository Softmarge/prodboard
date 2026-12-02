import crypto from "crypto";
import { prisma } from "@/lib/db";
import { normName } from "@/lib/owner";

// Request Update (F-TASK-10). A manager asks a task owner for an update; the
// owner answers through a single-use emailed link without signing in.

export const REQUEST_TTL_MS = 7 * 24 * 60 * 60_000; // link lifetime
export const REQUEST_COOLDOWN_MS = 24 * 60 * 60_000; // one request per task per day
export const ONBOARD_SNOOZE_MS = 7 * 24 * 60 * 60_000; // "Not now" hides the offer this long

export const STATUS_LABELS: Record<string, string> = {
  NOT_STARTED: "Not started",
  IN_PROGRESS: "In progress",
  BLOCKED: "Blocked",
  IN_REVIEW: "In review",
  COMPLETE: "Complete",
};

export function newRequestToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function hashToken(t: string): string {
  return crypto.createHash("sha256").update(t).digest("hex");
}

export type RequestState = "open" | "responded" | "expired" | "superseded";

export function requestState(r: { respondedAt: Date | null; supersededAt: Date | null; expiresAt: Date }): RequestState {
  if (r.respondedAt) return "responded";
  if (r.supersededAt) return "superseded";
  if (r.expiresAt.getTime() < Date.now()) return "expired";
  return "open";
}

// Find a request by the raw token from the link. Null when unknown.
export async function findByToken(token: string) {
  if (!token || token.length < 20 || token.length > 100) return null;
  return prisma.updateRequest.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { task: true },
  });
}

// May this recipient be offered a ProdBoard account? Only when they have none
// (by email or by the request's linked user) and have not said "Not now" lately.
export async function canOfferOnboarding(r: { organizationId: string; recipientUserId: string | null; recipientEmail: string; recipientName: string; onboardedUserId: string | null }): Promise<boolean> {
  if (r.recipientUserId || r.onboardedUserId) return false;
  const existing = await prisma.user.findUnique({ where: { email: r.recipientEmail.toLowerCase() }, select: { id: true } });
  if (existing) return false;
  const contact = await prisma.ownerContact.findUnique({
    where: { organizationId_nameKey: { organizationId: r.organizationId, nameKey: normName(r.recipientName) } },
    select: { onboardDeclinedAt: true },
  });
  if (contact?.onboardDeclinedAt && Date.now() - contact.onboardDeclinedAt.getTime() < ONBOARD_SNOOZE_MS) return false;
  return true;
}

// Split an owner label like "Tunde Bakare" into a first name and surname for
// prefilling the onboarding form.
export function splitName(label: string): { firstName: string; surname: string } {
  const parts = (label || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: "", surname: "" };
  return { firstName: parts[0], surname: parts.slice(1).join(" ") };
}
