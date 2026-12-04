import { withOwner, ojson, oerror } from "@/lib/ops/api";
import { orgDetail } from "@/lib/ops/metrics";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Opening a single organisation's detail is an audited event (FRD F-OPS-AUDIT-1).
export const GET = withOwner(async (owner, req, params) => {
  const id = params.id;
  const detail = await orgDetail(id);
  if (!detail) return oerror("Organisation not found.", 404);
  await audit({ ownerId: owner.id, action: "view_org", targetType: "org", targetId: id, req });
  return ojson(detail);
});
