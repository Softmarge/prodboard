import crypto from "crypto";
import { prisma } from "@/lib/db";
import { normName } from "@/lib/owner";
import { domainAllowed } from "@/lib/domains";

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
  const r = await prisma.updateRequest.findUnique({
    where: { tokenHash: hashToken(token) },
    include: { task: true, organization: { select: { status: true } } },
  });
  // A workspace pending deletion is locked: its emailed links stop working.
  if (!r || r.organization.status !== "ACTIVE") return null;
  return r;
}

// Where the owner stands with ProdBoard after answering:
// - "existing": they already have an account (sign in)
// - "can_join": no account, and their email is allowed in the organization
// - "ask_admin": no account, but their email domain is not allowed here
export type AccountStatus = "existing" | "can_join" | "ask_admin";

export async function accountStatus(r: { organizationId: string; recipientUserId: string | null; recipientEmail: string; onboardedUserId: string | null }): Promise<AccountStatus> {
  if (r.recipientUserId || r.onboardedUserId) return "existing";
  const email = r.recipientEmail.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email }, select: { id: true } });
  if (existing) return "existing";
  const org = await prisma.organization.findUnique({ where: { id: r.organizationId }, select: { allowedDomains: true } });
  return domainAllowed(email, org?.allowedDomains) ? "can_join" : "ask_admin";
}

// The fixed details a new account gets when created from an update request.
// The owner cannot edit these; corrections go through their org admin.
export async function onboardingDetails(r: { organizationId: string; recipientName: string; recipientEmail: string; task: { teamId: string | null; team: string } }) {
  const [org, team] = await Promise.all([
    prisma.organization.findUnique({ where: { id: r.organizationId }, select: { name: true } }),
    r.task.teamId ? prisma.team.findUnique({ where: { id: r.task.teamId }, select: { name: true } }) : Promise.resolve(null),
  ]);
  const { firstName, surname } = splitName(r.recipientName);
  return {
    fullName: r.recipientName.trim(),
    firstName,
    surname,
    email: r.recipientEmail.trim().toLowerCase(),
    organization: org?.name || "",
    team: team?.name || r.task.team || "",
  };
}

// Split an owner label like "Tunde Bakare" into a first name and surname for
// prefilling the onboarding form.
export function splitName(label: string): { firstName: string; surname: string } {
  const parts = (label || "").trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return { firstName: "", surname: "" };
  return { firstName: parts[0], surname: parts.slice(1).join(" ") };
}
