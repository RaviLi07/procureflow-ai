import { and, desc, eq, inArray, ne } from "drizzle-orm";
import Decimal from "decimal.js";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { dec } from "@/lib/decimal";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import {
  budgets,
  memberships,
  purchaseOrders,
  requisitions,
  suppliers,
} from "@/server/db/schema";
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
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid Purchase Order ID.", 400);
    }

    return await withAuthorizedTenant(req, "po:manage", async ({ user, tx }) => {
      const [po] = await tx
        .select()
        .from(purchaseOrders)
        .where(
          and(eq(purchaseOrders.id, parsedId.data), eq(purchaseOrders.tenantId, user.tenantId))
        );

      if (!po) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase Order not found.", 404);
      }

      if (po.status !== "APPROVED") {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Purchase Order '${po.poNumber}' must be APPROVED before issuing (current status: '${po.status}').`,
          400
        );
      }

      const [requisition] = await tx
        .select()
        .from(requisitions)
        .where(
          and(eq(requisitions.id, po.requisitionId), eq(requisitions.tenantId, user.tenantId))
        );

      // Update budget commitment: reservedAmount -> spentAmount
      let budgetUpdateSnapshot: Record<string, unknown> | null = null;
      if (requisition?.budgetId) {
        const [budget] = await tx
          .select()
          .from(budgets)
          .where(and(eq(budgets.id, requisition.budgetId), eq(budgets.tenantId, user.tenantId)));

        if (budget) {
          const poTotal = dec(po.totalAmount);
          const currentReserved = dec(budget.reservedAmount);
          const currentSpent = dec(budget.spentAmount);

          // Check if an earlier revision of this PO number was already issued
          const [priorIssuedRevision] = await tx
            .select()
            .from(purchaseOrders)
            .where(
              and(
                eq(purchaseOrders.tenantId, user.tenantId),
                eq(purchaseOrders.poNumber, po.poNumber),
                ne(purchaseOrders.id, po.id),
                inArray(purchaseOrders.status, [
                  "ISSUED",
                  "ACKNOWLEDGED",
                  "PARTIALLY_RECEIVED",
                  "RECEIVED",
                  "CLOSED",
                ])
              )
            )
            .orderBy(desc(purchaseOrders.revisionNumber));

          let nextReserved = currentReserved;
          let nextSpent = currentSpent;

          if (priorIssuedRevision) {
            // Only apply delta on PO revision re-issue
            const delta = poTotal.minus(dec(priorIssuedRevision.totalAmount));
            nextSpent = Decimal.max(new Decimal(0), currentSpent.plus(delta));
          } else {
            const estimatedTotal = dec(requisition.estimatedTotal);
            const releaseTarget = estimatedTotal.gt(0) ? estimatedTotal : poTotal;
            const releaseAmount = Decimal.min(currentReserved, releaseTarget);
            nextReserved = Decimal.max(new Decimal(0), currentReserved.minus(releaseAmount));
            nextSpent = currentSpent.plus(poTotal);
          }

          await tx
            .update(budgets)
            .set({
              reservedAmount: nextReserved.toFixed(4),
              spentAmount: nextSpent.toFixed(4),
              updatedAt: new Date(),
            })
            .where(and(eq(budgets.id, budget.id), eq(budgets.tenantId, user.tenantId)));

          budgetUpdateSnapshot = {
            budgetId: budget.id,
            previousReserved: budget.reservedAmount,
            previousSpent: budget.spentAmount,
            reservedAmount: nextReserved.toFixed(4),
            spentAmount: nextSpent.toFixed(4),
          };
        }
      }

      const now = new Date();
      const [updatedPo] = await tx
        .update(purchaseOrders)
        .set({
          status: "ISSUED",
          issuedAt: now,
          updatedAt: now,
        })
        .where(and(eq(purchaseOrders.id, po.id), eq(purchaseOrders.tenantId, user.tenantId)))
        .returning();

      if (requisition && requisition.status !== "PO_ISSUED" && requisition.status !== "CLOSED") {
        await tx
          .update(requisitions)
          .set({ status: "PO_ISSUED", updatedAt: now })
          .where(and(eq(requisitions.id, requisition.id), eq(requisitions.tenantId, user.tenantId)));
      }

      // Notify active supplier portal users
      const supplierMembers = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, user.tenantId),
            eq(memberships.supplierId, po.supplierId),
            eq(memberships.status, "ACTIVE")
          )
        );

      const [supplier] = await tx
        .select({ legalName: suppliers.legalName })
        .from(suppliers)
        .where(and(eq(suppliers.id, po.supplierId), eq(suppliers.tenantId, user.tenantId)));

      await createNotifications(tx, {
        tenantId: user.tenantId,
        userIds: supplierMembers.map((m) => m.userId),
        title: `Purchase Order ${po.poNumber} Issued`,
        message: `Official Purchase Order ${po.poNumber} (Rev #${po.revisionNumber}) for ${po.currency} ${po.totalAmount} has been issued to ${supplier?.legalName ?? "your organization"}. Please acknowledge delivery schedule.`,
        type: "PO_ISSUED",
        entityType: "PURCHASE_ORDER",
        entityId: po.id,
      });

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "PURCHASE_ORDER_ISSUED",
        entityType: "PURCHASE_ORDER",
        entityId: po.id,
        beforeState: { status: po.status, issuedAt: po.issuedAt?.toISOString() ?? null },
        afterState: {
          status: updatedPo.status,
          issuedAt: updatedPo.issuedAt?.toISOString() ?? null,
          ...(budgetUpdateSnapshot ? { budgetCommitment: budgetUpdateSnapshot } : {}),
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(updatedPo, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
