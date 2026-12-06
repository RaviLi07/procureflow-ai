import { and, eq, inArray } from "drizzle-orm";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { memberships, roles } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { performThreeWayMatch } from "@/server/modules/invoices/three-way-match.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid Invoice ID.", 400);
    }

    return await withAuthorizedTenant(req, "invoices:match", async ({ user, tx }) => {
      const result = await performThreeWayMatch(tx, user.tenantId, parsedId.data);

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "INVOICE_THREE_WAY_MATCHED",
        entityType: "INVOICE",
        entityId: result.invoice.id,
        afterState: {
          internalInvoiceNumber: result.invoice.internalInvoiceNumber,
          matchId: result.match.id,
          matchStatus: result.match.matchStatus,
          quantityVariance: result.match.quantityVariance,
          priceVariance: result.match.priceVariance,
          taxVariance: result.match.taxVariance,
          discrepancyCount: result.discrepancies.length,
          grnIds: result.match.grnIds,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      if (result.match.matchStatus === "DISCREPANCY_FLAGGED") {
        const financeAndAdminUsers = await tx
          .select({ userId: memberships.userId })
          .from(memberships)
          .innerJoin(roles, eq(memberships.roleId, roles.id))
          .where(
            and(
              eq(memberships.tenantId, user.tenantId),
              eq(memberships.status, "ACTIVE"),
              inArray(roles.key, ["FINANCE_EXECUTIVE", "COMPANY_ADMIN", "PROCUREMENT_MANAGER"])
            )
          );

        const targetUserIds = [
          result.invoice.uploadedBy,
          ...financeAndAdminUsers.map((u) => u.userId),
        ];

        await createNotifications(tx, {
          tenantId: user.tenantId,
          userIds: targetUserIds,
          title: `Invoice ${result.invoice.internalInvoiceNumber} Flagged for Discrepancy`,
          message: `3-way match detected ${result.discrepancies.length} discrepancy(ies) on supplier invoice ${result.invoice.supplierInvoiceNumber}. Review and resolve before finance approval.`,
          type: "INVOICE_DISCREPANCY",
          entityType: "INVOICE",
          entityId: result.invoice.id,
        });
      }

      return ok(result, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
