import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { invoices, memberships, purchaseOrders } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";

const rejectInvoiceSchema = z.object({
  reason: z.string().trim().min(3, "Rejection reason must be at least 3 characters.").max(1000),
});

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

    const body = await parseJsonBody(req, rejectInvoiceSchema);

    return await withAuthorizedTenant(req, "invoices:approve", async ({ user, tx }) => {
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, parsedId.data), eq(invoices.tenantId, user.tenantId)));

      if (!invoice) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Invoice not found.", 404);
      }

      if (invoice.status === "HANDED_OFF" || invoice.status === "REJECTED") {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Invoice '${invoice.internalInvoiceNumber}' in status '${invoice.status}' cannot be rejected.`,
          400
        );
      }

      const [updatedInvoice] = await tx
        .update(invoices)
        .set({
          status: "REJECTED",
          updatedAt: new Date(),
        })
        .where(and(eq(invoices.id, invoice.id), eq(invoices.tenantId, user.tenantId)))
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "INVOICE_REJECTED",
        entityType: "INVOICE",
        entityId: invoice.id,
        beforeState: {
          status: invoice.status,
          paymentStatus: invoice.paymentStatus,
        },
        afterState: {
          status: updatedInvoice.status,
          paymentStatus: updatedInvoice.paymentStatus,
          reason: body.reason,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      const [po] = await tx
        .select({ createdBy: purchaseOrders.createdBy })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.id, invoice.purchaseOrderId),
            eq(purchaseOrders.tenantId, user.tenantId)
          )
        );

      const supplierMembers = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, user.tenantId),
            eq(memberships.supplierId, invoice.supplierId),
            eq(memberships.status, "ACTIVE")
          )
        );

      await createNotifications(tx, {
        tenantId: user.tenantId,
        userIds: [
          invoice.uploadedBy,
          po?.createdBy ?? "",
          ...supplierMembers.map((m) => m.userId),
        ].filter(Boolean),
        title: `Invoice ${invoice.internalInvoiceNumber} Rejected`,
        message: `Supplier invoice ${invoice.supplierInvoiceNumber} was rejected by Finance. Reason: ${body.reason}`,
        type: "INVOICE_REJECTED",
        entityType: "INVOICE",
        entityId: invoice.id,
      });

      return ok(updatedInvoice, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
