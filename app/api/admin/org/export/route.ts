import { prisma } from "@/lib/db";
import { withAuth, error } from "@/lib/api";
import { dbUser, exportChunks, exportFilename, recordExport, SOURCE_IN_APP } from "@/lib/orgDeletion";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// FR-01..03: an admin downloads everything in the workspace as one JSON file,
// also while the organisation is pending deletion. Generated on request and
// streamed; nothing is written to storage.
export const GET = withAuth(async (user) => {
  const me = await dbUser(user.uid);
  if (!me || me.role !== "ADMIN" || me.organizationId !== user.oid) return error("Only an admin can export workspace data.", 403);
  const org = await prisma.organization.findUnique({ where: { id: user.oid }, select: { id: true, name: true } });
  if (!org) return error("Organisation not found.", 404);

  await recordExport({ orgId: org.id, orgName: org.name, byName: me.name, byEmail: me.email, source: SOURCE_IN_APP });

  const enc = new TextEncoder();
  const it = exportChunks(org.id);
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await it.next();
        if (done) controller.close();
        else controller.enqueue(enc.encode(value));
      } catch (e) {
        console.error("[org-export] failed", org.id);
        controller.error(e);
      }
    },
    async cancel() { await it.return(undefined); },
  });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="${exportFilename(org.name)}"`,
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
});
