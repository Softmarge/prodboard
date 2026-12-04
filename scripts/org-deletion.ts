// Operator tool for organisation deletion (FRD FR-29, FR-30). Uses the same
// service functions as the app, and writes the register with source OPERATOR.
//
// Run against ONE database, named explicitly in the shell. Never rely on a
// leftover DATABASE_URL:
//
//   DATABASE_URL="<url>" npm run org:admin -- status <orgId>
//   DATABASE_URL="<url>" npm run org:admin -- export <orgId> --out export.json --by "Operator name" --by-email ops@crestledge
//   DATABASE_URL="<url>" npm run org:admin -- request <orgId> --by "Name" --by-email x@y --role "Signatory" [--reason "..."]
//   DATABASE_URL="<url>" npm run org:admin -- cancel <orgId> --by "Name"
//   DATABASE_URL="<url>" npm run org:admin -- delete-now <orgId> --by "Name" --by-email x@y --instruction "<ref to written instruction>" --confirm-name "<exact org name>"
//   DATABASE_URL="<url>" npm run org:admin -- run-due
//
// Email requests: verify the requester is the organisation's signatory before
// running `request`. The completion email goes to the organisation's admins;
// confirm to an external requester yourself, since their address is not kept.

import fs from "fs";
import { prisma } from "../lib/db";
import {
  orgDeletionStatus, exportChunks, recordExport, requestDeletion, cancelDeletion, deleteOrganization,
  runDueDeletions, emailDeletionRequested, emailDeletionCancelled, fmtWhen, ORG_ACTIVE, SOURCE_OPERATOR,
} from "../lib/orgDeletion";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : undefined;
}
function need(name: string): string {
  const v = arg(name);
  if (!v) throw new Error(`Missing --${name}`);
  return v;
}

async function main() {
  const [cmd, orgId] = process.argv.slice(2);
  const host = (() => { try { return new URL(process.env.DATABASE_URL || "").host; } catch { return "(unset)"; } })();
  console.log(`Database host: ${host}`);
  if (!cmd) throw new Error("Usage: org:admin -- <status|export|request|cancel|delete-now|run-due> [orgId] [options]");

  if (cmd === "run-due") {
    console.log(JSON.stringify(await runDueDeletions(), null, 2));
    return;
  }
  if (!orgId) throw new Error("Give the organisation ID.");

  if (cmd === "status") {
    const s = await orgDeletionStatus(orgId);
    const records = await prisma.orgDeletionRecord.findMany({ where: { organizationId: orgId }, orderBy: { createdAt: "asc" } });
    console.log(JSON.stringify({ organisation: s, register: records }, null, 2));
    return;
  }

  if (cmd === "export") {
    const out = need("out");
    const s = await orgDeletionStatus(orgId);
    if (!s) throw new Error("Organisation not found.");
    await recordExport({ orgId, orgName: s.orgName, byName: need("by"), byEmail: need("by-email"), source: SOURCE_OPERATOR });
    const fd = fs.openSync(out, "w", 0o600);
    for await (const chunk of exportChunks(orgId)) fs.writeSync(fd, chunk);
    fs.closeSync(fd);
    console.log(`Export written to ${out}. Hand it over securely, then delete the local copy.`);
    return;
  }

  if (cmd === "request") {
    const r = await requestDeletion({
      orgId,
      requester: { id: null, name: need("by"), role: arg("role") || "Signatory (email request)", email: need("by-email") },
      reason: arg("reason"),
      source: SOURCE_OPERATOR,
    });
    if (!r.ok) throw new Error(r.reason === "already_pending" ? "Deletion already requested." : "Organisation not found.");
    await emailDeletionRequested(orgId, { orgName: r.orgName, requestedByName: "CrestLedge, at your organisation's request", scheduledFor: r.scheduledFor });
    console.log(`Pending deletion. Scheduled for ${fmtWhen(r.scheduledFor)}. Register entry ${r.recordId}.`);
    return;
  }

  if (cmd === "cancel") {
    const by = need("by");
    const r = await cancelDeletion({ orgId, byName: by });
    if (!r.ok) throw new Error("Organisation is not pending deletion.");
    await emailDeletionCancelled(orgId, { orgName: r.orgName, cancelledByName: by });
    console.log("Deletion cancelled. Members emailed.");
    return;
  }

  if (cmd === "delete-now") {
    // FR-30: skip the 14 days only with the organisation's written instruction on file.
    const instruction = need("instruction");
    const s = await orgDeletionStatus(orgId);
    if (!s) {
      console.log(JSON.stringify(await deleteOrganization(orgId, { force: true })));
      return;
    }
    if (need("confirm-name") !== s.orgName) throw new Error("--confirm-name does not match the organisation name exactly.");
    if (s.status === ORG_ACTIVE) {
      const r = await requestDeletion({
        orgId,
        requester: { id: null, name: need("by"), role: arg("role") || "Signatory (written instruction)", email: need("by-email") },
        reason: arg("reason"),
        source: SOURCE_OPERATOR,
        instruction,
        scheduledFor: new Date(),
      });
      if (!r.ok) throw new Error(`Could not record the request: ${r.reason}`);
    } else {
      await prisma.orgDeletionRecord.updateMany({
        where: { organizationId: orgId, cancelledAt: null, completedAt: null },
        data: { operatorInstruction: instruction },
      });
    }
    const result = await deleteOrganization(orgId, { force: true });
    console.log(JSON.stringify(result, null, 2));
    return;
  }

  throw new Error(`Unknown command: ${cmd}`);
}

main()
  .catch((e) => {
    console.error(e instanceof Error ? e.message : e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
