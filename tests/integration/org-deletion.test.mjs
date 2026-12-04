// Integration test for Delete Organisation (77 checks against the FRD's
// acceptance criteria). Drives the real API over HTTP.
//
// NEVER point this at staging or production: it seeds and deletes data.
// Needs a THROWAWAY Postgres with all migrations applied (timezone UTC), and
// the app built and started against it, with Resend pointed at the stub:
//
//   node tests/integration/stub-resend.mjs &            # records emails to /tmp/emails.jsonl
//   export DATABASE_URL=postgresql://localhost/prodboard_test DIRECT_URL=$DATABASE_URL
//   export AUTH_SECRET=test-secret-test-secret-123456 CRON_SECRET=cron-test-secret
//   export RESEND_API_KEY=re_test EMAIL_FROM=test@example.com RESEND_API_URL=http://localhost:4010
//   npx prisma migrate deploy && npx next build && npx next start -p 3000 &
//   node tests/integration/org-deletion.test.mjs

import pg from "pg";
import crypto from "crypto";
import { SignJWT } from "jose";

const DB = process.env.DATABASE_URL;
if (!/localhost|127\.0\.0\.1/.test(DB || "")) { console.error("Refusing to run: DATABASE_URL must be a local throwaway database."); process.exit(2); }
const BASE = "http://localhost:3000";
const SECRET = new TextEncoder().encode(process.env.AUTH_SECRET);
const c = new pg.Client({ connectionString: DB }); await c.connect();
const q = (s, p) => c.query(s, p).then((r) => r.rows);
let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log("PASS", msg); } else { fail++; console.log("FAIL", msg); } };
const sha = (s) => crypto.createHash("sha256").update(s).digest("hex");
const bcrypt = (await import("bcryptjs")).default;
const PW = "correct-horse-1";
const hash = await bcrypt.hash(PW, 10);

async function seedOrg(id, name) {
  await q(`INSERT INTO "Organization"(id,name,teams,"inviteToken") VALUES($1,$2,'{}',$3)`, [id, name, id + "-orgtok"]);
  const users = [["a1", "ADMIN"], ["a2", "ADMIN"], ["m1", "PM"], ["v1", "VIEWER"]];
  for (const [u, role] of users) {
    await q(`INSERT INTO "User"(id,email,name,"passwordHash",role,"organizationId") VALUES($1,$2,$3,$4,$5::"Role",$6)`, [id + u, `${id}${u}@ex.com`, id + u, hash, role, id]);
  }
  await q(`INSERT INTO "Team"(id,name,"organizationId") VALUES($1,'T',$2)`, [id + "t", id]);
  await q(`INSERT INTO "TeamMembership"(id,"userId","teamId") VALUES($1,$2,$3)`, [id + "tm", id + "m1", id + "t"]);
  await q(`INSERT INTO "Product"(id,name,"organizationId") VALUES($1,'P',$2)`, [id + "p", id]);
  await q(`INSERT INTO "Task"(id,title,team,owner,"organizationId","productId","updatedAt") VALUES($1,'Task',' ','x',$2,$3,now())`, [id + "k", id, id + "p"]);
  await q(`INSERT INTO "Activity"(id,type,author,"organizationId","taskId") VALUES($1,'note','x',$2,$3)`, [id + "act", id, id + "k"]);
  await q(`INSERT INTO "Notification"(id,"userId","organizationId",type,text) VALUES($1,$2,$3,'x','x')`, [id + "n", id + "m1", id]);
  await q(`INSERT INTO "InviteLink"(id,token,"organizationId") VALUES($1,$2,$3)`, [id + "il", id + "-linktok", id]);
  await q(`INSERT INTO "Thread"(id,"organizationId","contextType","contextId") VALUES($1,$2,'task',$3)`, [id + "th", id, id + "k"]);
  await q(`INSERT INTO "Message"(id,"threadId","authorId",body) VALUES($1,$2,$3,'hi')`, [id + "msg", id + "th", id + "m1"]);
  await q(`INSERT INTO "UpdateRequest"(id,"organizationId","taskId","requestedByName","recipientName","recipientEmail","tokenHash","expiresAt") VALUES($1,$2,$3,'a','b','b@ex.com',$4,now()+interval '7 days')`, [id + "ur", id, id + "k", sha(id + "-urtoken-0123456789abcdef")]);
  await q(`INSERT INTO "PendingSignup"(id,email,name,"passwordHash","inviteToken","codeHash","expiresAt","updatedAt") VALUES($1,$2,'n','h',$3,'h',now()+interval '1 hour',now())`, [id + "ps", id + "new@ex.com", id + "-linktok"]);
  await q(`INSERT INTO "RateLimit"(id,key,count,"expiresAt") VALUES($1,$2,1,now()+interval '1 hour'),($3,$4,1,now()+interval '1 hour')`, [id + "rl1", `login:1.2.3.4:${id}a1@ex.com:123`, id + "rl2", `api:${id}m1:123`]);
}
async function cookieFor(uid, oid, role) {
  const t = await new SignJWT({ uid, oid, role, name: uid, email: uid + "@ex.com" }).setProtectedHeader({ alg: "HS256" }).setIssuedAt().setExpirationTime("1h").sign(SECRET);
  return `pdt_session=${t}`;
}
async function call(method, path, cookie, body) {
  const r = await fetch(BASE + path, { method, redirect: "manual", headers: { "Content-Type": "application/json", ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text();
  let data; try { data = JSON.parse(text); } catch { data = text; }
  return { status: r.status, data, headers: r.headers };
}

await seedOrg("o1", "Acme Ltd");
await seedOrg("o2", "Other Co"); // must be untouched
const A1 = await cookieFor("o1a1", "o1", "ADMIN"), A2 = await cookieFor("o1a2", "o1", "ADMIN");
const M1 = await cookieFor("o1m1", "o1", "PM"), V1 = await cookieFor("o1v1", "o1", "VIEWER");

// --- permissions
for (const [who, ck] of [["PM", M1], ["Viewer", V1]]) {
  ok((await call("GET", "/api/admin/org/export", ck)).status === 403, `${who} export -> 403`);
  ok((await call("POST", "/api/admin/org/delete/start", ck, { orgName: "Acme Ltd", password: PW, exportAck: true })).status === 403, `${who} start -> 403`);
  ok((await call("POST", "/api/admin/org/delete/cancel", ck, { password: PW })).status === 403, `${who} cancel -> 403`);
}
// demoted admin with an old ADMIN token (H-02)
await q(`UPDATE "User" SET role='PM' WHERE id='o1a2'`);
ok((await call("GET", "/api/admin/org/export", A2)).status === 403, "demoted admin with ADMIN token -> 403 on export");
await q(`UPDATE "User" SET role='ADMIN' WHERE id='o1a2'`);

// --- export
const ex = await call("GET", "/api/admin/org/export", A1);
ok(ex.status === 200 && /attachment; filename="prodboard-export-acme-ltd-/.test(ex.headers.get("content-disposition") || ""), "admin export 200 with attachment filename");
ok(ex.data.members?.length === 4 && ex.data.members.every((m) => !("passwordHash" in m)), "export has 4 members, no password hashes");
ok(ex.data.inviteLinks?.length === 1 && !("token" in ex.data.inviteLinks[0]) && !("inviteToken" in ex.data.organization), "export has no invite tokens");
ok(ex.data.tasks?.length === 1 && ex.data.messages?.length === 1 && ex.data.updateRequests?.length === 1 && !("tokenHash" in ex.data.updateRequests[0]), "export has tasks, messages, update requests (no token hash)");
ok(!JSON.stringify(ex.data).includes("o2"), "export contains nothing from another org");
ok((await q(`SELECT count(*)::int n FROM "OrgExportRecord" WHERE "organizationId"='o1'`))[0].n === 1, "export recorded in register");

// --- org settings GET counts
const os = await call("GET", "/api/admin/org", A1);
ok(os.data.name === "Acme Ltd" && os.data.counts?.members === 4 && os.data.counts?.tasks === 1, "org settings returns name and counts");

// --- start: validation
ok((await call("POST", "/api/admin/org/delete/start", A1, { orgName: "acme ltd", password: PW, exportAck: true })).data.field === "orgName", "wrong-case name refused with field orgName");
const wp = await call("POST", "/api/admin/org/delete/start", A1, { orgName: "Acme Ltd", password: "nope", exportAck: true });
ok(wp.status === 401 && wp.data.field === "password", "wrong password -> 401 field password");
ok((await call("POST", "/api/admin/org/delete/start", A1, { orgName: "Acme Ltd", password: PW, exportAck: false })).status === 400, "export checkbox required");
ok((await q(`SELECT status FROM "Organization" WHERE id='o1'`))[0].status === "ACTIVE", "nothing changed after refused attempts");

// --- start ok, then a2 starts and replaces a1's code
let st = await call("POST", "/api/admin/org/delete/start", A1, { orgName: "Acme Ltd", password: PW, exportAck: true });
ok(st.status === 200 && /^o1\*\*\*@ex\.com$/.test(st.data.maskedEmail), `start ok, masked email ${st.data.maskedEmail}`);
await q(`UPDATE "PendingOrgDeletion" SET "codeHash"=$1 WHERE "organizationId"='o1'`, [sha("111111")]);
st = await call("POST", "/api/admin/org/delete/start", A2, { orgName: "Acme Ltd", password: PW, exportAck: true });
ok(st.status === 200, "second admin start ok");
ok((await call("POST", "/api/admin/org/delete/confirm", A1, { code: "111111" })).status === 400, "first admin's code stops working after second admin starts");
await q(`UPDATE "PendingOrgDeletion" SET "codeHash"=$1 WHERE "organizationId"='o1'`, [sha("222222")]);

// wrong codes: 5 attempts
let last;
for (let i = 0; i < 4; i++) last = await call("POST", "/api/admin/org/delete/confirm", A2, { code: "000000" });
ok(last.status === 400 && /1 attempt left/.test(last.data.error), "4 wrong codes -> 1 attempt left");
last = await call("POST", "/api/admin/org/delete/confirm", A2, { code: "000000" });
ok(last.status === 429, "5th wrong code -> 429, code discarded");
ok((await call("POST", "/api/admin/org/delete/confirm", A2, { code: "222222" })).status === 400, "right code after lockout refused");

// expired code
st = await call("POST", "/api/admin/org/delete/start", A2, { orgName: "Acme Ltd", password: PW, exportAck: true });
await q(`UPDATE "PendingOrgDeletion" SET "codeHash"=$1, "expiresAt"=now()-interval '1 minute' WHERE "organizationId"='o1'`, [sha("333333")]);
ok(/expired/.test((await call("POST", "/api/admin/org/delete/confirm", A2, { code: "333333" })).data.error || ""), "expired code refused");

// success
st = await call("POST", "/api/admin/org/delete/start", A2, { orgName: "Acme Ltd", password: PW, exportAck: true });
await q(`UPDATE "PendingOrgDeletion" SET "codeHash"=$1 WHERE "organizationId"='o1'`, [sha("444444")]);
const cf = await call("POST", "/api/admin/org/delete/confirm", A2, { code: "444444", reason: "Pilot ended" });
ok(cf.status === 200 && cf.data.membersEmailed === true, "confirm ok, members emailed (stubbed Resend)");
const org = (await q(`SELECT status,"deletionScheduledFor","deletionRequestedAt","deletionRequestedById" FROM "Organization" WHERE id='o1'`))[0];
const days = (new Date(org.deletionScheduledFor) - new Date(org.deletionRequestedAt)) / 864e5;
ok(org.status === "PENDING_DELETION" && days === 14 && org.deletionRequestedById === "o1a2", "org pending, scheduled +14 days, requester recorded");
const rec = (await q(`SELECT * FROM "OrgDeletionRecord" WHERE "organizationId"='o1'`))[0];
ok(rec.source === "IN_APP" && rec.requestedByRole === "ADMIN" && rec.reason === "Pilot ended" && rec.requestedByEmailHash === sha("o1a2@ex.com"), "register entry written with hash, role, reason");

// a second request while pending
const again = await call("POST", "/api/admin/org/delete/start", A1, { orgName: "Acme Ltd", password: PW, exportAck: true });
ok(again.status === 423, "start while pending -> 423 (locked)");

// --- pending lockout
ok((await call("GET", "/api/me/ping", M1)).status === 423, "member ping -> 423");
ok((await call("GET", "/api/bootstrap", A1)).status === 423, "admin bootstrap -> 423");
ok((await call("POST", "/api/tasks", A1, {})).status === 423, "admin write -> 423");
const sts = await call("GET", "/api/org/status", M1);
ok(sts.status === 200 && sts.data.status === "PENDING_DELETION" && sts.data.requestedByName === "o1a2" && sts.data.isAdmin === false, "member can read status");
ok((await call("GET", "/api/admin/org/export", M1)).status === 423, "member export while pending -> 423");
ok((await call("GET", "/api/admin/org/export", A1)).status === 200, "admin export while pending -> 200");
ok((await call("GET", "/api/me/ping", await cookieFor("o2m1", "o2", "PM"))).status === 200, "other org unaffected");
// invites and signups
ok((await call("GET", "/api/invite/o1-linktok")).status === 410, "invite link -> 410 while pending");
ok((await call("GET", "/api/invite/o1-orgtok")).status === 410, "legacy org invite token -> 410 while pending");
const su = await call("POST", "/api/auth/signup/start", null, { firstName: "N", surname: "S", email: "x@ex.com", password: "abcdefgh1234", inviteToken: "o1-linktok", acceptedTerms: true });
ok(su.status === 410, "signup start via invite -> 410");
const sv = await call("POST", "/api/auth/signup/verify", null, { email: "o1new@ex.com", code: "1234" });
ok(sv.status === 400 || sv.status === 410, `signup verify mid-flight refused (${sv.status})`);
await q(`UPDATE "PendingSignup" SET "codeHash"=$1 WHERE id='o1ps'`, [sha("1234")]);
const sv2 = await call("POST", "/api/auth/signup/verify", null, { email: "o1new@ex.com", code: "1234" });
ok(sv2.status === 410 && /no longer accepting/.test(sv2.data.error), "signup verify with right code -> 410 'no longer accepting members'");
ok((await call("GET", "/api/update-request/o1-urtoken-0123456789abcdef")).status === 404, "update-request link dead while pending");
// dashboard page renders locked screen
const dash = await fetch(BASE + "/dashboard", { headers: { Cookie: M1 } }).then((r) => r.text());
ok(/is scheduled for deletion/.test(dash) && !/Cancel deletion/.test(dash), "member dashboard shows locked screen without cancel");
const dashA = await fetch(BASE + "/dashboard", { headers: { Cookie: A1 } }).then((r) => r.text());
ok(/Cancel deletion/.test(dashA) && /Download export/.test(dashA), "admin locked screen has export and cancel");

// --- cancel
ok((await call("POST", "/api/admin/org/delete/cancel", A1, { password: "bad" })).status === 401, "cancel wrong password -> 401");
ok((await call("POST", "/api/admin/org/delete/cancel", A1, { password: PW })).status === 200, "admin cancel ok");
const o2 = (await q(`SELECT status,"deletionScheduledFor" FROM "Organization" WHERE id='o1'`))[0];
ok(o2.status === "ACTIVE" && o2.deletionScheduledFor === null, "org active again");
ok((await q(`SELECT "cancelledByName" FROM "OrgDeletionRecord" WHERE "organizationId"='o1'`))[0].cancelledByName === "o1a1", "register records who cancelled");
ok((await call("GET", "/api/me/ping", M1)).status === 200, "member access restored");
ok((await call("POST", "/api/admin/org/delete/cancel", A1, { password: PW })).status === 409, "cancel when not pending -> 409");

// --- request again, then run the job
st = await call("POST", "/api/admin/org/delete/start", A1, { orgName: "Acme Ltd", password: PW, exportAck: true });
const fsx = await import("fs");
const codeMail = fsx.readFileSync("/tmp/emails.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l)).filter((m) => m.to === "o1a1@ex.com" && /Your code to delete/.test(m.subject)).pop();
const realCode = /is (\d{6})\./.exec(codeMail.text)?.[1];
ok(!!realCode, `code email delivered to requesting admin with a 6-digit code`);
ok((await call("POST", "/api/admin/org/delete/confirm", A1, { code: realCode })).status === 200, "second request confirmed with the real emailed code");

// cron auth
ok((await call("GET", "/api/cron/org-deletions")).status === 401, "cron without key -> 401 (reaches route, not middleware)");
ok((await call("GET", "/api/cron/org-deletions?key=wrong")).status === 401, "cron wrong key -> 401");
let run = await call("GET", `/api/cron/org-deletions?key=${process.env.CRON_SECRET}`);
ok(run.status === 200 && run.data.deleted === 0, "job before due date deletes nothing");
ok((await q(`SELECT count(*)::int n FROM "Organization" WHERE id='o1'`))[0].n === 1, "org still there before due");

// make it due
await q(`UPDATE "Organization" SET "deletionScheduledFor"=now()-interval '1 minute' WHERE id='o1'`);
run = await call("GET", `/api/cron/org-deletions?key=${process.env.CRON_SECRET}`);
ok(run.status === 200 && run.data.deleted === 1 && run.data.notClean.length === 0, `job deleted 1 org cleanly ${JSON.stringify(run.data)}`);
const tables = (await q(`SELECT table_name FROM information_schema.columns WHERE column_name='organizationId' AND table_schema='public' AND table_name NOT IN ('OrgDeletionRecord','OrgExportRecord')`)).map((r) => r.table_name);
let left = 0;
for (const t of tables) left += (await q(`SELECT count(*)::int n FROM "${t}" WHERE "organizationId"='o1'`))[0].n;
left += (await q(`SELECT count(*)::int n FROM "Organization" WHERE id='o1'`))[0].n;
ok(left === 0, `0 rows left for o1 across ${tables.length} org-scoped tables + Organization`);
ok((await q(`SELECT count(*)::int n FROM "Message" WHERE id='o1msg'`))[0].n === 0 && (await q(`SELECT count(*)::int n FROM "TeamMembership" WHERE id='o1tm'`))[0].n === 0, "child rows (messages, memberships) gone");
ok((await q(`SELECT count(*)::int n FROM "PendingSignup" WHERE id='o1ps'`))[0].n === 0, "PendingSignup via org invite gone");
ok((await q(`SELECT count(*)::int n FROM "RateLimit" WHERE id IN ('o1rl1','o1rl2')`))[0].n === 0, "RateLimit rows for members gone");
ok((await q(`SELECT count(*)::int n FROM "RateLimit" WHERE id IN ('o2rl1','o2rl2')`))[0].n === 2, "other org's RateLimit rows kept");
ok((await q(`SELECT count(*)::int n FROM "User" WHERE "organizationId"='o2'`))[0].n === 4 && (await q(`SELECT count(*)::int n FROM "PendingSignup" WHERE id='o2ps'`))[0].n === 1, "other org untouched");
const done = (await q(`SELECT * FROM "OrgDeletionRecord" WHERE "organizationId"='o1' ORDER BY "createdAt" DESC`))[0];
ok(done.completedAt && done.verifiedClean === true && done.rowsDeleted.users === 4 && done.rowsDeleted.pendingSignups === 1 && done.rowsDeleted.rateLimits >= 2 && done.confirmationSentAt, `register complete ${JSON.stringify(done.rowsDeleted)}`);
ok((await q(`SELECT count(*)::int n FROM "OrgDeletionRecord" WHERE "organizationId"='o1'`))[0].n === 2 && (await q(`SELECT count(*)::int n FROM "OrgExportRecord" WHERE "organizationId"='o1'`))[0].n === 2, "register (2 requests, 2 exports) survives deletion");

// idempotent rerun
run = await call("GET", `/api/cron/org-deletions?key=${process.env.CRON_SECRET}`);
ok(run.status === 200 && run.data.deleted === 0 && run.data.failed === 0, "rerun: no error, no change");

// deleted member's old cookie
const ping = await call("GET", "/api/me/ping", M1);
ok(ping.status === 401 && /pdt_session=;/.test(ping.headers.get("set-cookie") || ""), "deleted member's cookie -> 401 and cleared");
const d2 = await fetch(BASE + "/dashboard", { headers: { Cookie: M1 }, redirect: "manual" });
ok(d2.status === 307 && /\/api\/auth\/logout/.test(d2.headers.get("location") || ""), "deleted member's dashboard -> logout redirect");
const lo = await fetch(BASE + "/api/auth/logout", { headers: { Cookie: M1 }, redirect: "manual" });
ok(lo.status === 307 && /\/login$/.test(lo.headers.get("location") || ""), "logout GET clears and goes to /login");

// orphan path: a register entry whose org vanished mid-run
await q(`INSERT INTO "OrgDeletionRecord"(id,"organizationId","organizationName",source,"requestedByName","requestedByRole","requestedByEmailHash","requestedAt","scheduledFor") VALUES('orph','gone','Gone','IN_APP','x','ADMIN','h',now(),now()-interval '1 day')`);
run = await call("GET", `/api/cron/org-deletions?key=${process.env.CRON_SECRET}`);
const orph = (await q(`SELECT * FROM "OrgDeletionRecord" WHERE id='orph'`))[0];
ok(run.data.finished === 1 && orph.completedAt && orph.verifiedClean === true && orph.confirmationFailed === true, "orphan register entry finished on rerun");

// digest skips pending orgs
await q(`UPDATE "Organization" SET status='PENDING_DELETION', "deletionScheduledFor"=now()+interval '5 days' WHERE id='o2'`);
await q(`UPDATE "User" SET "emailDigest"=true WHERE "organizationId"='o2'`);
await q(`UPDATE "Notification" SET "createdAt"=now()-interval '1 hour' WHERE "organizationId"='o2'`);
const dg = await call("GET", `/api/cron/digest?key=${process.env.CRON_SECRET}`);
ok(dg.status === 200 && dg.data.consideredUsers === 0, `digest skips pending org's users (${JSON.stringify(dg.data)})`);

// --- emails
const mails = fsx.readFileSync("/tmp/emails.jsonl", "utf8").trim().split("\n").map((l) => JSON.parse(l));
const subj = (re) => mails.filter((m) => re.test(m.subject));
ok(mails.every((m) => !String(m.to).startsWith("o2")), "no email ever went to the other org");
const reqd = subj(/^Acme Ltd will be deleted on /);
ok(reqd.length === 8 && new Set(reqd.map((m) => m.to)).size === 4, `deletion-requested email to all 4 members on each of 2 requests (${reqd.length})`);
ok(subj(/^Deletion of Acme Ltd cancelled$/).length === 4, "cancellation email to all 4 members");
const comp = subj(/^Acme Ltd has been permanently deleted$/);
ok(comp.length === 2 && comp.every((m) => /o1a[12]@/.test(m.to)) && /roll off within 7 days/.test(comp[0].text), "completion email to requester + admins only, mentions 7-day backups");
ok(subj(/^Deletion finished without confirmation for org gone$/).length === 1 && mails.filter((m) => m.to === "crestledge@gmail.com").every((m) => !/@ex\.com/.test(m.text)), "ops alert sent, with no member emails in it");
ok(!/<script/i.test(reqd[0].html), "emails are escaped HTML");

console.log(`\n${pass} passed, ${fail} failed`);
await c.end();
process.exit(fail ? 1 : 0);
