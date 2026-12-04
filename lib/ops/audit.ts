import { prisma } from "@/lib/db";

export function geoCountry(req: Request): string | null {
  return req.headers.get("x-vercel-ip-country") || null;
}

// Append a row to the Ops audit trail. Never throws into the request path.
export async function audit(opts: {
  ownerId?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  reason?: string | null;
  req: Request;
}): Promise<void> {
  try {
    await prisma.opsAuditLog.create({
      data: {
        ownerId: opts.ownerId ?? null,
        action: opts.action,
        targetType: opts.targetType ?? null,
        targetId: opts.targetId ?? null,
        reason: opts.reason ?? null,
        country: geoCountry(opts.req),
        userAgent: (opts.req.headers.get("user-agent") || "").slice(0, 300) || null,
      },
    });
  } catch {
    /* audit must not break the action */
  }
}
