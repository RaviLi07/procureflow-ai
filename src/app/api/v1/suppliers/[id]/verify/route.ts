import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { memberships, suppliers } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";

const verifyTargetStatuses = ["VERIFIED", "REJECTED", "SUSPENDED"] as const;

const verifySupplierSchema = z
  .object({
    status: z.enum(verifyTargetStatuses).optional(),
    verificationStatus: z.enum(verifyTargetStatuses).optional(),
    reason: z.string().trim().max(500).optional(),
    notes: z.string().trim().max(500).optional(),
  })
  .refine((data) => Boolean(data.status ?? data.verificationStatus), {
    message: "Target verification status ('VERIFIED', 'REJECTED', or 'SUSPENDED') is required.",
  });

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    if (!uuidSchema.safeParse(id).success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid supplier id.", 400);
    }

    const body = await parseJsonBody(req, verifySupplierSchema);
    const targetStatus = (body.status ?? body.verificationStatus)!;
    const reason = body.reason ?? body.notes ?? null;

    return await withAuthorizedTenant(req, "suppliers:verify", async ({ user, tx }) => {
      const [existing] = await tx
        .select()
        .from(suppliers)
        .where(and(eq(suppliers.id, id), eq(suppliers.tenantId, user.tenantId)));

      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Supplier not found.", 404);
      }

      if (existing.verificationStatus === targetStatus) {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Supplier is already in ${targetStatus} status.`,
          400
        );
      }

      const [updated] = await tx
        .update(suppliers)
        .set({
          verificationStatus: targetStatus,
          updatedAt: new Date(),
        })
        .where(and(eq(suppliers.id, id), eq(suppliers.tenantId, user.tenantId)))
        .returning();

      const portalUsers = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, user.tenantId),
            eq(memberships.supplierId, id),
            eq(memberships.status, "ACTIVE")
          )
        );

      if (portalUsers.length > 0) {
        await createNotifications(tx, {
          tenantId: user.tenantId,
          userIds: portalUsers.map((u) => u.userId),
          title: `Supplier Verification Status: ${targetStatus}`,
          message: reason
            ? `Your supplier profile (${existing.supplierCode}) status changed from ${existing.verificationStatus} to ${targetStatus}. Note: ${reason}`
            : `Your supplier profile (${existing.supplierCode}) status changed from ${existing.verificationStatus} to ${targetStatus}.`,
          type: "SUPPLIER_VERIFICATION",
          entityType: "SUPPLIER",
          entityId: id,
        });
      }

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: `SUPPLIER_${targetStatus}`,
        entityType: "SUPPLIER",
        entityId: id,
        beforeState: {
          verificationStatus: existing.verificationStatus,
        },
        afterState: {
          verificationStatus: updated.verificationStatus,
          reason,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(updated, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
