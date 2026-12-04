import { json } from "@/lib/api";
import { getOpsCookie, readOpsToken, clearOpsSession, clearPending } from "@/lib/ops/session";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const token = getOpsCookie();
  const claims = token ? await readOpsToken(token) : null;
  clearOpsSession();
  clearPending();
  if (claims) await audit({ ownerId: claims.sub, action: "signout", req });
  return json({ ok: true });
}
