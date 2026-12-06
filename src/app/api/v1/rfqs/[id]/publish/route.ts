import { and, eq, inArray } from "drizzle-orm";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { memberships, rfqs, rfqSuppliers } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    if (!uuidSchema.safeParse(id).success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid RFQ id.", 400);
    }

    return await withAuthorizedTenant(req, "rfqs:manage", async ({ user, tx }) => {
      const [existing] = await tx
        .select()
        .from(rfqs)
        .where(and(eq(rfqs.id, id), eq(rfqs.tenantId, user.tenantId)));

      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "RFQ not found.", 404);
      }

      if (existing.status !== "DRAFT") {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Only DRAFT RFQs can be published (current status: ${existing.status}).`,
          400
        );
      }

      const invitedRows = await tx
        .select({ supplierId: rfqSuppliers.supplierId })
        .from(rfqSuppliers)
        .where(
          and(
            eq(rfqSuppliers.tenantId, user.tenantId),
            eq(rfqSuppliers.rfqId, id)
          )
        );

      if (invitedRows.length === 0) {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          "Cannot publish an RFQ without at least one invited supplier.",
          400
        );
      }

      const [updated] = await tx
        .update(rfqs)
        .set({
          status: "PUBLISHED",
          updatedAt: new Date(),
        })
        .where(and(eq(rfqs.id, id), eq(rfqs.tenantId, user.tenantId)))
        .returning();

      const invitedSupplierIds = invitedRows.map((r) => r.supplierId);
      const portalUsers = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, user.tenantId),
            eq(memberships.status, "ACTIVE"),
            inArray(memberships.supplierId, invitedSupplierIds)
          )
        );

      if (portalUsers.length > 0) {
        await createNotifications(tx, {
          tenantId: user.tenantId,
          userIds: portalUsers.map((u) => u.userId),
          title: `RFQ Published: ${updated.rfqNumber}`,
          message: `You are invited to quote on "${updated.title}". Submission deadline: ${updated.submissionDeadline.toISOString().slice(0, 16).replace("T", " ")} UTC.`,
          type: "RFQ_PUBLISHED",
          entityType: "RFQ",
          entityId: updated.id,
        });
      }

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "RFQ_PUBLISHED",
        entityType: "RFQ",
        entityId: updated.id,
        beforeState: { status: existing.status },
        afterState: {
          status: updated.status,
          invitedSupplierCount: invitedSupplierIds.length,
          notifiedUsersCount: portalUsers.length,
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
