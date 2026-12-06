import { eq, asc } from "drizzle-orm";
import { z } from "zod";
import { withAuthorizedTenant, parseJsonBody } from "@/server/auth/guard";
import { productCategories } from "@/server/db/schema";
import { ok, fail, getRequestId } from "@/server/http/response";

const createCatSchema = z.object({
  code: z.string().trim().min(2).max(30),
  name: z.string().trim().min(2).max(120),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "requisitions:read", async ({ user, tx }) => {
      const rows = await tx
        .select()
        .from(productCategories)
        .where(eq(productCategories.tenantId, user.tenantId))
        .orderBy(asc(productCategories.name));
      return ok(rows, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "inventory:manage", async ({ user, tx }) => {
      const body = await parseJsonBody(req, createCatSchema);
      const [created] = await tx
        .insert(productCategories)
        .values({
          tenantId: user.tenantId,
          code: body.code.toUpperCase(),
          name: body.name,
        })
        .returning();
      return ok(created, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
