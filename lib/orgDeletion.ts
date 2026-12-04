import crypto from "crypto";
import { prisma } from "@/lib/db";
import { sendEmail, sendEmailBatch } from "@/lib/email";
import { brandedEmail } from "@/lib/emailTemplate";

// Delete Organisation (FRD: Delete Organisation, Org Settings).
//
// Lifecycle: ACTIVE -> PENDING_DELETION (locked for 14 days, any admin can
// cancel) -> permanently deleted by the daily job. Every step is written to the
// deletion register (OrgDeletionRecord / OrgExportRecord), which has no foreign
// key to Organization so it survives the deletion it records.
//
// These functions are shared by the API routes, the cron job and the operator
// script (scripts/org-deletion.ts), so every path behaves the same.

export const ORG_ACTIVE = "ACTIVE";
export const ORG_PENDING = "PENDING_DELETION";

const DAY_MS = 24 * 60 * 60_000;
export const DELETION_PAUSE_MS = 14 * DAY_MS;
export const CODE_TTL_MS = 10 * 60_000;
export const CODE_MAX_ATTEMPTS = 5;
export const REGISTER_RETENTION_YEARS = 6;
export const BACKUP_ROLLOFF_DAYS = 7;
export const FAILURE_ALERT_AFTER = 2;

export const SOURCE_IN_APP = "IN_APP";
export const SOURCE_OPERATOR = "OPERATOR";

export const RATE = {
  start: { limit: 5, windowMs: 60 * 60_000 }, // FR-10: 5 requests per admin per hour
  confirm: { limit: 10, windowMs: 60 * 60_000 },
  cancel: { limit: 10, windowMs: 60 * 60_000 },
} as const;

export function opsEmail(): string {
  return process.env.OPS_ALERT_EMAIL || "crestledge@gmail.com";
}

export function appOrigin(): string {
  return (process.env.APP_ORIGIN || "https://prodboard.app").replace(/\/$/, "");
}

// ---------- small helpers ----------

export function sha256(s: string): string {
  return crypto.createHash("sha256").update(s).digest("hex");
}

export function emailHash(email: string): string {
  return sha256(email.trim().toLowerCase());
}

export function newCode6(): string {
  return String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
}

// Constant-time comparison of a typed code against its stored SHA-256.
export function codeMatches(code: string, storedHash: string): boolean {
  const a = Buffer.from(sha256(code), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// "ad***@acme.com" for the "we sent a code to" line.
export function maskEmail(email: string): string {
  const [local, domain] = email.split("@");
  if (!domain) return "***";
  const keep = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${keep}***@${domain}`;
}

export function daysLeft(scheduledFor: Date, now = new Date()): number {
  return Math.max(0, Math.ceil((scheduledFor.getTime() - now.getTime()) / DAY_MS));
}

// Server-side wording for emails: an exact date, time and zone (never "soon").
export function fmtWhen(d: Date): string {
  return d.toLocaleString("en-GB", {
    day: "numeric", month: "long", year: "numeric", hour: "2-digit", minute: "2-digit",
    timeZone: "Africa/Lagos", timeZoneName: "short",
  });
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// The current role and details of a signed-in user, read from the database
// rather than the session token, so a demoted admin with an old token cannot
// act (audit H-02). Null when the account no longer exists.
export async function dbUser(uid: string) {
  return prisma.user.findUnique({
    where: { id: uid },
    select: { id: true, name: true, email: true, role: true, passwordHash: true, organizationId: true, lockedAt: true },
  });
}

export async function orgMembers(orgId: string) {
  return prisma.user.findMany({
    where: { organizationId: orgId },
    select: { id: true, name: true, email: true, role: true, lockedAt: true },
    orderBy: { createdAt: "asc" },
  });
}

// ---------- status ----------

export async function orgDeletionStatus(orgId: string) {
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { id: true, name: true, status: true, deletionRequestedAt: true, deletionScheduledFor: true, deletionRequestedById: true },
  });
  if (!org) return null;
  const [requester, admins, record] = await Promise.all([
    org.deletionRequestedById ? prisma.user.findUnique({ where: { id: org.deletionRequestedById }, select: { name: true } }) : Promise.resolve(null),
    prisma.user.findMany({ where: { organizationId: orgId, role: "ADMIN", lockedAt: null }, select: { name: true }, orderBy: { createdAt: "asc" } }),
    org.status === ORG_PENDING ? openRecord(orgId) : Promise.resolve(null),
  ]);
  return {
    orgId: org.id,
    orgName: org.name,
    status: org.status,
    requestedAt: org.deletionRequestedAt,
    scheduledFor: org.deletionScheduledFor,
    requestedByName: requester?.name || record?.requestedByName || null,
    source: record?.source || null,
    admins: admins.map((a) => a.name),
  };
}

async function openRecord(orgId: string) {
  return prisma.orgDeletionRecord.findFirst({
    where: { organizationId: orgId, cancelledAt: null, completedAt: null },
    orderBy: { createdAt: "desc" },
  });
}

// ---------- export ----------

type Section = {
  key: string;
  model: string;
  where: (orgId: string) => Record<string, unknown>;
  strip?: string[]; // secrets never exported
};

// FR-01: everything in the workspace, minus password hashes and link tokens.
const EXPORT_SECTIONS: Section[] = [
  { key: "members", model: "user", where: (id) => ({ organizationId: id }), strip: ["passwordHash"] },
  { key: "teams", model: "team", where: (id) => ({ organizationId: id }) },
  { key: "teamMemberships", model: "teamMembership", where: (id) => ({ team: { organizationId: id } }) },
  { key: "teamLeads", model: "teamLead", where: (id) => ({ team: { organizationId: id } }) },
  { key: "products", model: "product", where: (id) => ({ organizationId: id }) },
  { key: "tasks", model: "task", where: (id) => ({ organizationId: id }) },
  { key: "activity", model: "activity", where: (id) => ({ organizationId: id }) },
  { key: "updateRequests", model: "updateRequest", where: (id) => ({ organizationId: id }), strip: ["tokenHash"] },
  { key: "ownerContacts", model: "ownerContact", where: (id) => ({ organizationId: id }) },
  { key: "threads", model: "thread", where: (id) => ({ organizationId: id }) },
  { key: "messages", model: "message", where: (id) => ({ thread: { organizationId: id } }) },
  { key: "productGroups", model: "productGroup", where: (id) => ({ organizationId: id }) },
  { key: "inviteLinks", model: "inviteLink", where: (id) => ({ organizationId: id }), strip: ["token"] },
  { key: "featureAlerts", model: "featureAlert", where: (id) => ({ organizationId: id }) },
];

const PAGE = 500;

// Yields the export as JSON text in pieces, paging each table, so a large
// organisation is streamed rather than built in memory or written to disk (FR-02).
export async function* exportChunks(orgId: string): AsyncGenerator<string> {
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: {
      id: true, name: true, createdAt: true, teams: true, allowedDomains: true, emailClassification: true,
      requestUpdateByEmail: true, status: true, deletionRequestedAt: true, deletionScheduledFor: true,
    },
  });
  if (!org) throw new Error("Organisation not found");
  yield `{"exportedAt":${JSON.stringify(new Date().toISOString())},"format":"prodboard-export-v1","organization":${JSON.stringify(org)}`;
  const db = prisma as any;
  for (const s of EXPORT_SECTIONS) {
    yield `,${JSON.stringify(s.key)}:[`;
    let last: string | null = null;
    let first = true;
    for (;;) {
      const where = last ? { AND: [s.where(orgId), { id: { gt: last } }] } : s.where(orgId);
      const rows: any[] = await db[s.model].findMany({ where, orderBy: { id: "asc" }, take: PAGE });
      if (!rows.length) break;
      const parts = rows.map((r) => {
        if (s.strip) for (const f of s.strip) delete r[f];
        return JSON.stringify(r);
      });
      yield (first ? "" : ",") + parts.join(",");
      first = false;
      last = rows[rows.length - 1].id;
      if (rows.length < PAGE) break;
    }
    yield "]";
  }
  yield "}";
}

export function exportFilename(orgName: string, now = new Date()): string {
  const slug = orgName.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "workspace";
  return `prodboard-export-${slug}-${now.toISOString().slice(0, 10)}.json`;
}

// FR-03: every export is in the register, even when no deletion follows.
export async function recordExport(opts: { orgId: string; orgName: string; byName: string; byEmail: string; source: string }) {
  await prisma.orgExportRecord.create({
    data: { organizationId: opts.orgId, organizationName: opts.orgName, byName: opts.byName, byEmailHash: emailHash(opts.byEmail), source: opts.source },
  });
  const rec = await openRecord(opts.orgId);
  if (rec) await prisma.orgDeletionRecord.update({ where: { id: rec.id }, data: { exportsTaken: { increment: 1 } } });
}

// ---------- request and cancel ----------

export type Requester = { id: string | null; name: string; role: string; email: string };

export async function requestDeletion(opts: {
  orgId: string;
  requester: Requester;
  reason?: string | null;
  source: string;
  instruction?: string | null; // operator immediate deletion only
  scheduledFor?: Date; // defaults to now + 14 days
  now?: Date;
}): Promise<{ ok: true; scheduledFor: Date; recordId: string; orgName: string } | { ok: false; reason: "not_found" | "already_pending" }> {
  const now = opts.now ?? new Date();
  const scheduledFor = opts.scheduledFor ?? new Date(now.getTime() + DELETION_PAUSE_MS);
  return prisma.$transaction(async (tx) => {
    const org = await tx.organization.findUnique({ where: { id: opts.orgId }, select: { id: true, name: true } });
    if (!org) return { ok: false as const, reason: "not_found" as const };
    // Conditional on ACTIVE so two admins confirming at once cannot both win.
    const moved = await tx.organization.updateMany({
      where: { id: org.id, status: ORG_ACTIVE },
      data: { status: ORG_PENDING, deletionRequestedAt: now, deletionScheduledFor: scheduledFor, deletionRequestedById: opts.requester.id },
    });
    if (moved.count !== 1) return { ok: false as const, reason: "already_pending" as const };
    const rec = await tx.orgDeletionRecord.create({
      data: {
        organizationId: org.id,
        organizationName: org.name,
        source: opts.source,
        requestedByName: opts.requester.name,
        requestedByRole: opts.requester.role,
        requestedByEmailHash: emailHash(opts.requester.email),
        reason: opts.reason?.trim().slice(0, 500) || null,
        operatorInstruction: opts.instruction?.trim() || null,
        requestedAt: now,
        scheduledFor,
      },
    });
    await tx.pendingOrgDeletion.deleteMany({ where: { organizationId: org.id } });
    return { ok: true as const, scheduledFor, recordId: rec.id, orgName: org.name };
  });
}

export async function cancelDeletion(opts: { orgId: string; byName: string; now?: Date }): Promise<{ ok: true; orgName: string } | { ok: false; reason: "not_pending" }> {
  const now = opts.now ?? new Date();
  return prisma.$transaction(async (tx) => {
    const moved = await tx.organization.updateMany({
      where: { id: opts.orgId, status: ORG_PENDING },
      data: { status: ORG_ACTIVE, deletionRequestedAt: null, deletionScheduledFor: null, deletionRequestedById: null },
    });
    if (moved.count !== 1) return { ok: false as const, reason: "not_pending" as const };
    await tx.orgDeletionRecord.updateMany({
      where: { organizationId: opts.orgId, cancelledAt: null, completedAt: null },
      data: { cancelledAt: now, cancelledByName: opts.byName },
    });
    const org = await tx.organization.findUnique({ where: { id: opts.orgId }, select: { name: true } });
    return { ok: true as const, orgName: org?.name || "" };
  });
}

// ---------- emails ----------

export function codeEmail(opts: { orgName: string; code: string }) {
  const origin = appOrigin();
  return {
    subject: `Your code to delete ${opts.orgName} on ProdBoard`,
    html: brandedEmail({
      origin,
      heading: "Confirm organisation deletion",
      intro: `Use this code to confirm that <b>${esc(opts.orgName)}</b> should be deleted. It expires in 10 minutes.`,
      code: opts.code,
      outro: "If this wasn't you, change your password and tell your admins straight away. Nothing has been deleted yet.",
    }),
    text: `Your code to delete ${opts.orgName} on ProdBoard is ${opts.code}. It expires in 10 minutes. If this wasn't you, change your password and tell your admins. Nothing has been deleted yet.`,
  };
}

function memberMessages(members: { email: string }[], subject: string, heading: string, introHtml: string, introText: string, outro?: string) {
  const origin = appOrigin();
  const html = brandedEmail({ origin, heading, intro: introHtml, outro });
  return members.map((m) => ({ to: m.email, subject, html, text: introText + (outro ? `\n\n${outro}` : "") }));
}

export async function emailDeletionRequested(orgId: string, opts: { orgName: string; requestedByName: string; scheduledFor: Date }) {
  const members = await orgMembers(orgId);
  const admins = members.filter((m) => m.role === "ADMIN" && !m.lockedAt).map((m) => m.name);
  const when = fmtWhen(opts.scheduledFor);
  const contact = admins.length ? `your admins (${admins.join(", ")})` : `CrestLedge at ${opsEmail()}`;
  const intro =
    `${esc(opts.requestedByName)} has asked for <b>${esc(opts.orgName)}</b> to be deleted from ProdBoard.<br/><br/>` +
    `The workspace is locked for everyone from now. On <b>${esc(when)}</b> it and all its data (products, tasks, history, teams and invites) will be permanently deleted.<br/><br/>` +
    `Until then, an admin can download an export or cancel the deletion. If you think this is a mistake, contact ${esc(contact)}.`;
  const text =
    `${opts.requestedByName} has asked for ${opts.orgName} to be deleted from ProdBoard.\n\n` +
    `The workspace is locked for everyone from now. On ${when} it and all its data will be permanently deleted.\n\n` +
    `Until then, an admin can download an export or cancel the deletion. If you think this is a mistake, contact ${contact}.`;
  return sendEmailBatch(memberMessages(members, `${opts.orgName} will be deleted on ${when}`, "Workspace scheduled for deletion", intro, text));
}

export async function emailDeletionCancelled(orgId: string, opts: { orgName: string; cancelledByName: string }) {
  const members = await orgMembers(orgId);
  const intro = `${esc(opts.cancelledByName)} cancelled the deletion of <b>${esc(opts.orgName)}</b>. The workspace is open again and nothing was deleted.`;
  const text = `${opts.cancelledByName} cancelled the deletion of ${opts.orgName}. The workspace is open again and nothing was deleted.`;
  return sendEmailBatch(memberMessages(members, `Deletion of ${opts.orgName} cancelled`, "Deletion cancelled", intro, text));
}

async function emailDeletionCompleted(to: string[], opts: { orgName: string; completedAt: Date }) {
  const when = fmtWhen(opts.completedAt);
  const intro =
    `<b>${esc(opts.orgName)}</b> and all its data were permanently deleted from ProdBoard on <b>${esc(when)}</b>.<br/><br/>` +
    `Copies in our backups roll off within ${BACKUP_ROLLOFF_DAYS} days. Questions: ${esc(opsEmail())}.`;
  const text =
    `${opts.orgName} and all its data were permanently deleted from ProdBoard on ${when}.\n\n` +
    `Copies in our backups roll off within ${BACKUP_ROLLOFF_DAYS} days. Questions: ${opsEmail()}.`;
  return sendEmailBatch(memberMessages(to.map((email) => ({ email })), `${opts.orgName} has been permanently deleted`, "Organisation deleted", intro, text));
}

async function alertOps(subject: string, lines: string[]) {
  // IDs and counts only, never names or emails.
  const body = lines.join("\n");
  await sendEmail({ to: opsEmail(), subject, html: `<pre style="font-family:monospace">${esc(body)}</pre>`, text: body }).catch(() => false);
}

// ---------- permanent deletion ----------

async function countRows(orgId: string): Promise<Record<string, number>> {
  const byOrg = { organizationId: orgId };
  const [
    users, products, tasks, activities, inviteLinks, productGroups, featureAlerts, featureAlertDismissals,
    teams, teamMemberships, teamLeads, threads, messages, updateRequests, ownerContacts, notifications,
    taskHighlights, passwordResets, pendingNameChanges, pendingEmailChanges, pendingOrgDeletions,
  ] = await Promise.all([
    prisma.user.count({ where: byOrg }),
    prisma.product.count({ where: byOrg }),
    prisma.task.count({ where: byOrg }),
    prisma.activity.count({ where: byOrg }),
    prisma.inviteLink.count({ where: byOrg }),
    prisma.productGroup.count({ where: byOrg }),
    prisma.featureAlert.count({ where: byOrg }),
    prisma.featureAlertDismissal.count({ where: { alert: byOrg } }),
    prisma.team.count({ where: byOrg }),
    prisma.teamMembership.count({ where: { team: byOrg } }),
    prisma.teamLead.count({ where: { team: byOrg } }),
    prisma.thread.count({ where: byOrg }),
    prisma.message.count({ where: { thread: byOrg } }),
    prisma.updateRequest.count({ where: byOrg }),
    prisma.ownerContact.count({ where: byOrg }),
    prisma.notification.count({ where: byOrg }),
    prisma.taskHighlight.count({ where: { task: byOrg } }),
    prisma.passwordReset.count({ where: { user: byOrg } }),
    prisma.pendingNameChange.count({ where: { user: byOrg } }),
    prisma.pendingEmailChange.count({ where: { user: byOrg } }),
    prisma.pendingOrgDeletion.count({ where: byOrg }),
  ]);
  return {
    organization: 1, users, products, tasks, activities, inviteLinks, productGroups, featureAlerts, featureAlertDismissals,
    teams, teamMemberships, teamLeads, threads, messages, updateRequests, ownerContacts, notifications,
    taskHighlights, passwordResets, pendingNameChanges, pendingEmailChanges, pendingOrgDeletions,
  };
}

// FR-23: zero rows left for the organisation ID in every table that carries
// organizationId (Notification included: it has no relation to Organization and
// goes through User), plus the Organization row itself.
export async function verifyClean(orgId: string): Promise<{ clean: boolean; remaining: Record<string, number> }> {
  const byOrg = { organizationId: orgId };
  const [organization, users, products, tasks, activities, inviteLinks, productGroups, featureAlerts, teams, threads, updateRequests, ownerContacts, notifications, pendingOrgDeletions] =
    await Promise.all([
      prisma.organization.count({ where: { id: orgId } }),
      prisma.user.count({ where: byOrg }),
      prisma.product.count({ where: byOrg }),
      prisma.task.count({ where: byOrg }),
      prisma.activity.count({ where: byOrg }),
      prisma.inviteLink.count({ where: byOrg }),
      prisma.productGroup.count({ where: byOrg }),
      prisma.featureAlert.count({ where: byOrg }),
      prisma.team.count({ where: byOrg }),
      prisma.thread.count({ where: byOrg }),
      prisma.updateRequest.count({ where: byOrg }),
      prisma.ownerContact.count({ where: byOrg }),
      prisma.notification.count({ where: byOrg }),
      prisma.pendingOrgDeletion.count({ where: byOrg }),
    ]);
  const remaining = { organization, users, products, tasks, activities, inviteLinks, productGroups, featureAlerts, teams, threads, updateRequests, ownerContacts, notifications, pendingOrgDeletions };
  return { clean: Object.values(remaining).every((n) => n === 0), remaining };
}

export type DeleteResult =
  | { outcome: "deleted"; orgId: string; clean: boolean; rowsDeleted: Record<string, number>; emailed: boolean }
  | { outcome: "finished"; orgId: string; clean: boolean } // org row was already gone; register completed
  | { outcome: "skipped"; orgId: string; why: "not_due" | "not_pending" | "not_found" };

// Permanently delete one organisation. Idempotent: rerunning after a partial
// failure finishes the work without error (FR-25). `force` skips the pending and
// due checks; only the operator's immediate deletion uses it (FR-30).
export async function deleteOrganization(orgId: string, opts: { now?: Date; force?: boolean } = {}): Promise<DeleteResult> {
  const now = opts.now ?? new Date();
  const org = await prisma.organization.findUnique({
    where: { id: orgId },
    select: { id: true, name: true, status: true, deletionScheduledFor: true, deletionRequestedById: true, inviteToken: true },
  });
  if (!org) return finishOrphan(orgId, now);
  if (!opts.force) {
    if (org.status !== ORG_PENDING) return { outcome: "skipped", orgId, why: "not_pending" };
    if (!org.deletionScheduledFor || org.deletionScheduledFor > now) return { outcome: "skipped", orgId, why: "not_due" };
  }

  // FR-22: member addresses are held in memory only, to send the completion
  // emails and clear rate-limit rows, then dropped when this function returns.
  const members = await prisma.user.findMany({ where: { organizationId: orgId }, select: { id: true, email: true, role: true } });
  const links = await prisma.inviteLink.findMany({ where: { organizationId: orgId }, select: { token: true } });
  const tokens = links.map((l) => l.token).concat(org.inviteToken ? [org.inviteToken] : []);
  const rowsDeleted = await countRows(orgId);

  const extra = await prisma.$transaction(
    async (tx) => {
      // Notification has no relation to Organization; clear it explicitly
      // (it would also go with each User).
      await tx.notification.deleteMany({ where: { organizationId: orgId } });
      const gone = await tx.organization.deleteMany({
        where: opts.force ? { id: orgId } : { id: orgId, status: ORG_PENDING, deletionScheduledFor: { lte: now } },
      });
      if (gone.count !== 1) throw new SkipDeletion();
      const signups = await tx.pendingSignup.deleteMany({
        where: { OR: [...(tokens.length ? [{ inviteToken: { in: tokens } }] : []), { organization: org.name }] },
      });
      // Rate-limit keys are bucket:identifier:window; identifiers are an email
      // (sometimes ip:email) or a user id. Match on the delimited value so
      // "ann@x.com" never matches "joann@x.com".
      const needles = members.flatMap((m) => [`:${m.email}:`, `:${m.id}:`]);
      let limits = 0;
      for (let i = 0; i < needles.length; i += 100) {
        const r = await tx.rateLimit.deleteMany({ where: { OR: needles.slice(i, i + 100).map((n) => ({ key: { contains: n } })) } });
        limits += r.count;
      }
      return { pendingSignups: signups.count, rateLimits: limits };
    },
    { timeout: 60_000, maxWait: 10_000 },
  ).catch((e) => {
    if (e instanceof SkipDeletion) return null;
    throw e;
  });
  if (!extra) return { outcome: "skipped", orgId, why: "not_pending" };
  Object.assign(rowsDeleted, extra);

  const { clean, remaining } = await verifyClean(orgId);
  let rec = await prisma.orgDeletionRecord.findFirst({ where: { organizationId: orgId, cancelledAt: null }, orderBy: { createdAt: "desc" } });
  if (!rec) {
    // Defensive: a forced deletion with no request on file still gets a register entry.
    rec = await prisma.orgDeletionRecord.create({
      data: {
        organizationId: orgId, organizationName: org.name, source: SOURCE_OPERATOR, requestedByName: "unknown",
        requestedByRole: "unknown", requestedByEmailHash: "", requestedAt: now, scheduledFor: now,
      },
    });
  }
  await prisma.orgDeletionRecord.update({
    where: { id: rec.id },
    data: { completedAt: now, rowsDeleted, verifiedClean: clean },
  });
  console.log("[org-deletion] deleted", orgId, JSON.stringify(rowsDeleted), clean ? "clean" : "NOT CLEAN");
  if (!clean) {
    await alertOps(`Deletion check failed for org ${orgId}`, [
      `Organisation ID: ${orgId}`,
      `Register entry: ${rec.id}`,
      "Rows remaining after deletion:",
      ...Object.entries(remaining).filter(([, n]) => n > 0).map(([t, n]) => `  ${t}: ${n}`),
    ]);
  }

  // FR-24: requester and all admins.
  const to = Array.from(new Set(members.filter((m) => m.role === "ADMIN" || m.id === org.deletionRequestedById).map((m) => m.email)));
  const emailed = to.length ? await emailDeletionCompleted(to, { orgName: org.name, completedAt: now }) : false;
  await prisma.orgDeletionRecord.update({
    where: { id: rec.id },
    data: emailed ? { confirmationSentAt: new Date() } : { confirmationFailed: true },
  });
  return { outcome: "deleted", orgId, clean, rowsDeleted, emailed };
}

class SkipDeletion extends Error {}

// The org row is already gone (an earlier run deleted it, then failed before
// finishing the register). Verify and complete the register entry. Completion
// emails cannot be sent: the addresses were never stored, by design.
async function finishOrphan(orgId: string, now: Date): Promise<DeleteResult> {
  const rec = await prisma.orgDeletionRecord.findFirst({ where: { organizationId: orgId, cancelledAt: null, completedAt: null }, orderBy: { createdAt: "desc" } });
  if (!rec) return { outcome: "skipped", orgId, why: "not_found" };
  const { clean } = await verifyClean(orgId);
  await prisma.orgDeletionRecord.updateMany({
    where: { id: rec.id, completedAt: null },
    data: { completedAt: now, verifiedClean: clean, confirmationFailed: true },
  });
  await alertOps(`Deletion finished without confirmation for org ${orgId}`, [
    `Organisation ID: ${orgId}`,
    `Register entry: ${rec.id}`,
    `Verified clean: ${clean}`,
    "The organisation row was already gone, so completion emails could not be sent. Send the confirmation manually.",
  ]);
  return { outcome: "finished", orgId, clean };
}

// ---------- the daily job ----------

export async function runDueDeletions(now = new Date()) {
  const due = await prisma.organization.findMany({
    where: { status: ORG_PENDING, deletionScheduledFor: { lte: now } },
    select: { id: true },
    orderBy: { deletionScheduledFor: "asc" },
  });
  // Register entries whose organisation is already gone but never completed.
  const open = await prisma.orgDeletionRecord.findMany({
    where: { completedAt: null, cancelledAt: null, scheduledFor: { lte: now } },
    select: { organizationId: true },
  });
  const ids = Array.from(new Set([...due.map((o) => o.id), ...open.map((r) => r.organizationId)]));

  const results: DeleteResult[] = [];
  const failures: string[] = [];
  for (const id of ids) {
    try {
      results.push(await deleteOrganization(id, { now }));
    } catch (e) {
      // The transaction rolled back: the organisation stays pending and the
      // next run retries. Alert after repeated failures.
      failures.push(id);
      console.error("[org-deletion] failed", id, (e as Error)?.name || "error");
      const rec = await prisma.orgDeletionRecord.findFirst({ where: { organizationId: id, cancelledAt: null, completedAt: null }, orderBy: { createdAt: "desc" } });
      if (rec) {
        const updated = await prisma.orgDeletionRecord.update({ where: { id: rec.id }, data: { failureCount: { increment: 1 }, lastFailureAt: now } });
        if (updated.failureCount >= FAILURE_ALERT_AFTER) {
          await alertOps(`Deletion failing for org ${id}`, [`Organisation ID: ${id}`, `Register entry: ${rec.id}`, `Failed runs: ${updated.failureCount}`]);
        }
      }
    }
  }

  // Housekeeping: expired codes, and register entries past retention (FR-28).
  const cutoff = new Date(now);
  cutoff.setFullYear(cutoff.getFullYear() - REGISTER_RETENTION_YEARS);
  const [codes, records, exportsPurged] = await Promise.all([
    prisma.pendingOrgDeletion.deleteMany({ where: { expiresAt: { lt: now } } }),
    prisma.orgDeletionRecord.deleteMany({ where: { createdAt: { lt: cutoff } } }),
    prisma.orgExportRecord.deleteMany({ where: { createdAt: { lt: cutoff } } }),
  ]);

  return {
    considered: ids.length,
    deleted: results.filter((r) => r.outcome === "deleted").length,
    finished: results.filter((r) => r.outcome === "finished").length,
    skipped: results.filter((r) => r.outcome === "skipped").length,
    failed: failures.length,
    notClean: results.filter((r) => (r.outcome === "deleted" || r.outcome === "finished") && !r.clean).map((r) => r.orgId),
    housekeeping: { expiredCodes: codes.count, registerPurged: records.count, exportLogPurged: exportsPurged.count },
  };
}
