import { eq, asc } from "drizzle-orm";
import { z } from "zod";
import { withAuthorizedTenant, parseJsonBody } from "@/server/auth/guard";
import { warehouses } from "@/server/db/schema";
import { ok, fail, getRequestId } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const createWhSchema = z.object({
  code: z.string().trim().min(2).max(40),
  name: z.string().trim().min(2).max(150),
  address: z.record(z.string()).default({}),
  managerUserId: z.string().uuid().optional().nullable(),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "requisitions:read", async ({ user, tx }) => {
      const rows = await tx
        .select()
        .from(warehouses)
        .where(eq(warehouses.tenantId, user.tenantId))
        .orderBy(asc(warehouses.name));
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
      const body = await parseJsonBody(req, createWhSchema);
      const [created] = await tx
        .insert(warehouses)
        .values({
          tenantId: user.tenantId,
          code: body.code.toUpperCase(),
          name: body.name,
          address: body.address,
          managerUserId: body.managerUserId ?? null,
        })
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "WAREHOUSE_CREATED",
        entityType: "WAREHOUSE",
        entityId: created.id,
        afterState: created as unknown as Record<string, unknown>,
        requestId,
      });

      return ok(created, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
