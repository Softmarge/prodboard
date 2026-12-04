import { z } from "zod";
import { prisma } from "@/lib/db";
import { withAuth, json, error, isAdmin } from "@/lib/api";
import { normalizeDomains } from "@/lib/domains";

export const runtime = "nodejs";

export const GET = withAuth(async (user) => {
  if (!isAdmin(user)) return error("Only an admin can view org settings.", 403);
  const org = await prisma.organization.findUnique({ where: { id: user.oid }, select: { name: true, status: true, allowedDomains: true, emailClassification: true, requestUpdateByEmail: true } });
  // Counts for the Danger zone's delete confirmation.
  const [members, products, tasks] = await Promise.all([
    prisma.user.count({ where: { organizationId: user.oid } }),
    prisma.product.count({ where: { organizationId: user.oid } }),
    prisma.task.count({ where: { organizationId: user.oid } }),
  ]);
  return json({
    name: org?.name ?? "",
    status: org?.status ?? "ACTIVE",
    counts: { members, products, tasks },
    allowedDomains: org?.allowedDomains ?? [],
    emailClassification: org?.emailClassification ?? "Internal",
    requestUpdateByEmail: org?.requestUpdateByEmail ?? false,
  });
});

// Either setting can be saved on its own.
const Patch = z.object({
  allowedDomains: z.array(z.string().max(255)).max(50).optional(),
  emailClassification: z.string().trim().min(1).max(40).optional(),
  requestUpdateByEmail: z.boolean().optional(),
});

export const PATCH = withAuth(async (user, req) => {
  if (!isAdmin(user)) return error("Only an admin can change org settings.", 403);
  let data;
  try {
    data = Patch.parse(await req.json());
  } catch {
    return error("Invalid settings. The classification label must be 1 to 40 characters.");
  }
  const patch: { allowedDomains?: string[]; emailClassification?: string; requestUpdateByEmail?: boolean } = {};
  if (data.allowedDomains !== undefined) patch.allowedDomains = normalizeDomains(data.allowedDomains);
  if (data.emailClassification !== undefined) patch.emailClassification = data.emailClassification.replace(/\s+/g, " ");
  if (data.requestUpdateByEmail !== undefined) patch.requestUpdateByEmail = data.requestUpdateByEmail;
  if (!Object.keys(patch).length) return error("Nothing to save.");
  const org = await prisma.organization.update({ where: { id: user.oid }, data: patch, select: { allowedDomains: true, emailClassification: true, requestUpdateByEmail: true } });
  return json({ ok: true, allowedDomains: org.allowedDomains, emailClassification: org.emailClassification, requestUpdateByEmail: org.requestUpdateByEmail });
});
