import { withOwner, ojson } from "@/lib/ops/api";
import { overview } from "@/lib/ops/metrics";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = withOwner(async () => {
  return ojson(await overview());
});
