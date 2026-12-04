import { z } from "zod";
import { prisma } from "@/lib/db";
import { json, error } from "@/lib/api";
import { hashPassword } from "@/lib/auth";
import { passwordProblem } from "@/lib/password";
import { ownerBySetupToken } from "@/lib/ops/setup";
import { audit } from "@/lib/ops/audit";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Body = z.object({ token: z.string().min(16), password: z.string().max(200) });

// Setup step 1: set the owner's password (token must be valid).
export async function POST(req: Request) {
  let data;
  try {
    data = Body.parse(await req.json());
  } catch {
    return error("Invalid request.");
  }
  const owner = await ownerBySetupToken(data.token);
  if (!owner) return error("This setup link is invalid or has expired. Request a new one.", 400);

  const problem = passwordProblem(data.password);
  if (problem) return error(problem);

  await prisma.platformOwner.update({ where: { id: owner.id }, data: { passwordHash: await hashPassword(data.password) } });
  await audit({ ownerId: owner.id, action: "setup_password_set", req });
  return json({ ok: true });
}
