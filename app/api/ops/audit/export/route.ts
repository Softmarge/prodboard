import { withOwnerStepUp } from "@/lib/ops/api";
import { prisma } from "@/lib/db";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function csvCell(v: unknown): string {
  const s = v == null ? "" : String(v);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Export the audit log as CSV. Step-up TOTP required (FRD F-OPS-2FA-3), and the
// export itself is audited.
export const GET = withOwnerStepUp(async (owner, req) => {
  const rows = (await prisma.opsAuditLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 10000,
    include: { owner: { select: { email: true } } },
  })) as any[];

  const header = ["createdAt", "action", "ownerEmail", "targetType", "targetId", "reason", "country", "userAgent"];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push([r.createdAt.toISOString(), r.action, r.owner?.email ?? "", r.targetType ?? "", r.targetId ?? "", r.reason ?? "", r.country ?? "", r.userAgent ?? ""].map(csvCell).join(","));
  }
  await audit({ ownerId: owner.id, action: "export_audit", reason: `${rows.length} rows`, req });

  return new Response(lines.join("\n"), {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="ops-audit-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
});
