import { eq } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import {
  assertSuperAdmin,
  parseJsonBody,
  requireAuth,
  requirePermission,
} from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { withSystemDb } from "@/server/db/client";
import { tenants } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const updateTenantSchema = z.object({
  name: z.string().trim().min(2).max(150).optional(),
  status: z.enum(["ACTIVE", "SUSPENDED", "TRIAL"]).optional(),
  gstin: z.string().trim().max(20).optional().nullable(),
  pan: z.string().trim().max(20).optional().nullable(),
  currency: z.string().trim().length(3).optional(),
  fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).optional(),
  settings: z.record(z.unknown()).optional(),
});

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const user = await requireAuth(req);
    requirePermission(user, "platform:manage");
    assertSuperAdmin(user);

    const { id } = await context.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid tenant ID.", 400);
    }

    const body = await parseJsonBody(req, updateTenantSchema);

    const updated = await withSystemDb(async (tx) => {
      const [existing] = await tx
        .select()
        .from(tenants)
        .where(eq(tenants.id, parsedId.data));

      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Tenant not found.", 404);
      }

      const [next] = await tx
        .update(tenants)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.gstin !== undefined ? { gstin: body.gstin } : {}),
          ...(body.pan !== undefined ? { pan: body.pan } : {}),
          ...(body.currency !== undefined ? { currency: body.currency.toUpperCase() } : {}),
          ...(body.fiscalYearStartMonth !== undefined
            ? { fiscalYearStartMonth: body.fiscalYearStartMonth }
            : {}),
          ...(body.settings !== undefined
            ? { settings: { ...existing.settings, ...body.settings } }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(tenants.id, existing.id))
        .returning();

      await recordAudit(tx, {
        tenantId: existing.id,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "PLATFORM_TENANT_UPDATED",
        entityType: "tenant",
        entityId: existing.id,
        beforeState: {
          name: existing.name,
          status: existing.status,
          currency: existing.currency,
        },
        afterState: {
          name: next.name,
          status: next.status,
          currency: next.currency,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return next;
    });

    return ok(updated, { requestId });
  } catch (err) {
    return fail(err, requestId);
  }
}
