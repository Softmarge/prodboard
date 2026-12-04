import { withOwner, ojson } from "@/lib/ops/api";
import { prisma } from "@/lib/db";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withOwner(async (_owner, req) => {
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || undefined;
  const before = url.searchParams.get("before"); // ISO createdAt to page older
  const take = Math.min(parseInt(url.searchParams.get("take") || "100", 10) || 100, 200);

  const where: any = {};
  if (action) where.action = action;
  if (before) where.createdAt = { lt: new Date(before) };

  const rows = await prisma.opsAuditLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: take + 1,
    include: { owner: { select: { email: true } } },
  });
  const hasMore = rows.length > take;
  const page = (hasMore ? rows.slice(0, take) : rows) as any[];

  return ojson({
    rows: page.map((r) => ({
      id: r.id,
      action: r.action,
      ownerEmail: r.owner?.email ?? null,
      targetType: r.targetType,
      targetId: r.targetId,
      reason: r.reason,
      country: r.country,
      createdAt: r.createdAt.toISOString(),
    })),
    nextBefore: hasMore ? page[page.length - 1].createdAt.toISOString() : null,
  });
});
