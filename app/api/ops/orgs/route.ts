import { withOwner, ojson } from "@/lib/ops/api";
import { directory, type DirectoryRow } from "@/lib/ops/metrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SORTABLE: (keyof DirectoryRow)[] = ["name", "createdAt", "members", "activeMembers7", "openTasks", "tasksUpdated7", "daysSinceActivity", "lastActivityAt"];

export const GET = withOwner(async (_owner, req) => {
  const url = new URL(req.url);
  const q = (url.searchParams.get("q") || "").trim().toLowerCase();
  const status = url.searchParams.get("status") || "";
  const inactive = parseInt(url.searchParams.get("inactiveDays") || "", 10);
  const sort = url.searchParams.get("sort") || "lastActivityAt";
  const dir = url.searchParams.get("dir") === "asc" ? 1 : -1;

  let rows = await directory();
  if (q) rows = rows.filter((r) => r.name.toLowerCase().includes(q));
  if (status) rows = rows.filter((r) => r.status === status);
  if (!Number.isNaN(inactive)) rows = rows.filter((r) => r.daysSinceActivity === null || r.daysSinceActivity >= inactive);

  const key = (SORTABLE as string[]).includes(sort) ? (sort as keyof DirectoryRow) : "lastActivityAt";
  rows.sort((a, b) => {
    const av = a[key];
    const bv = b[key];
    if (av === null) return 1;
    if (bv === null) return -1;
    if (av < bv) return -1 * dir;
    if (av > bv) return 1 * dir;
    return 0;
  });

  return ojson({ rows, total: rows.length });
});
