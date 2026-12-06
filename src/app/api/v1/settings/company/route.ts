import { eq } from "drizzle-orm";
import { z } from "zod";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { tenants } from "@/server/db/schema";
import { AppError, fail, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const updateCompanySettingsSchema = z.object({
  name: z.string().trim().min(2).max(150).optional(),
  gstin: z.string().trim().max(20).optional().nullable(),
  pan: z.string().trim().max(20).optional().nullable(),
  currency: z.string().trim().length(3).optional(),
  fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).optional(),
  settings: z.record(z.unknown()).optional(),
});

export async function GET(req: Request) {
  try {
    return await withAuthorizedTenant(req, "settings:read", async ({ user, tx, requestId }) => {
      const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, user.tenantId));
      if (!tenant) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Company profile not found.", 404);
      }
      return ok(tenant, { requestId });
    });
  } catch (err) {
    return fail(err);
  }
}

export async function PATCH(req: Request) {
  try {
    const body = await parseJsonBody(req, updateCompanySettingsSchema);
    return await withAuthorizedTenant(req, "settings:write", async ({ user, tx, requestId }) => {
      const [existing] = await tx.select().from(tenants).where(eq(tenants.id, user.tenantId));
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Company profile not found.", 404);
      }

      const [updated] = await tx
        .update(tenants)
        .set({
          ...(body.name !== undefined ? { name: body.name } : {}),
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
        .where(eq(tenants.id, user.tenantId))
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "COMPANY_SETTINGS_UPDATED",
        entityType: "tenant",
        entityId: user.tenantId,
        beforeState: {
          name: existing.name,
          gstin: existing.gstin,
          currency: existing.currency,
          settings: existing.settings,
        },
        afterState: {
          name: updated.name,
          gstin: updated.gstin,
          currency: updated.currency,
          settings: updated.settings,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(updated, { requestId });
    });
  } catch (err) {
    return fail(err);
  }
}
