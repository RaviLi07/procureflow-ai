import crypto from "node:crypto";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { invoices, purchaseOrders, suppliers } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";

const erpHandoffSchema = z.object({
  action: z.enum(["HANDOFF", "MARK_PAID"]).optional().default("HANDOFF"),
  erpSystem: z.string().trim().min(1).max(80).optional().default("SAP_S4HANA"),
  paymentReference: z.string().trim().max(120).optional(),
});

async function parseOptionalHandoffBody(req: Request) {
  const raw = await req.text();
  if (!raw.trim()) return erpHandoffSchema.parse({});
  try {
    return erpHandoffSchema.parse(JSON.parse(raw));
  } catch (err) {
    if (err instanceof z.ZodError) throw err;
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
  }
}

function generateErpHandoffRef(): string {
  const year = new Date().getUTCFullYear();
  const suffix = crypto.randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
  return `ERP-${year}-${suffix}`;
}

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

    const body = await parseOptionalHandoffBody(req);

    return await withAuthorizedTenant(req, "invoices:handoff", async ({ user, tx }) => {
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, parsedId.data), eq(invoices.tenantId, user.tenantId)));

      if (!invoice) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Invoice not found.", 404);
      }

      if (body.action === "HANDOFF") {
        if (invoice.status !== "FINANCE_APPROVED") {
          throw new AppError(
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Invoice '${invoice.internalInvoiceNumber}' must be FINANCE_APPROVED before ERP handoff (current status: '${invoice.status}').`,
            400
          );
        }
      } else {
        // MARK_PAID
        if (invoice.status !== "FINANCE_APPROVED" && invoice.status !== "HANDED_OFF") {
          throw new AppError(
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Invoice '${invoice.internalInvoiceNumber}' must be FINANCE_APPROVED or HANDED_OFF before marking paid (current status: '${invoice.status}').`,
            400
          );
        }
        if (invoice.paymentStatus === "PAID") {
          throw new AppError(
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Invoice '${invoice.internalInvoiceNumber}' is already marked as PAID.`,
            400
          );
        }
      }

      const now = new Date();
      const erpHandoffRef = invoice.erpHandoffRef ?? generateErpHandoffRef();
      const nextPaymentStatus = body.action === "MARK_PAID" ? "PAID" : "HANDED_OFF";

      const [updatedInvoice] = await tx
        .update(invoices)
        .set({
          status: "HANDED_OFF",
          paymentStatus: nextPaymentStatus,
          erpHandoffRef,
          updatedAt: now,
        })
        .where(and(eq(invoices.id, invoice.id), eq(invoices.tenantId, user.tenantId)))
        .returning();

      const [supplier] = await tx
        .select({
          supplierCode: suppliers.supplierCode,
          legalName: suppliers.legalName,
          gstin: suppliers.gstin,
        })
        .from(suppliers)
        .where(and(eq(suppliers.id, invoice.supplierId), eq(suppliers.tenantId, user.tenantId)));

      const [po] = await tx
        .select({ poNumber: purchaseOrders.poNumber })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.id, invoice.purchaseOrderId),
            eq(purchaseOrders.tenantId, user.tenantId)
          )
        );

      const erpPayload = {
        erpHandoffRef,
        erpSystem: body.erpSystem,
        action: body.action,
        handedOffAt: now.toISOString(),
        internalInvoiceNumber: updatedInvoice.internalInvoiceNumber,
        supplierInvoiceNumber: updatedInvoice.supplierInvoiceNumber,
        poNumber: po?.poNumber ?? null,
        supplierCode: supplier?.supplierCode ?? null,
        supplierName: supplier?.legalName ?? null,
        supplierGstin: updatedInvoice.supplierGstin ?? supplier?.gstin ?? null,
        currency: updatedInvoice.currency,
        subtotalAmount: updatedInvoice.subtotalAmount,
        taxAmount: updatedInvoice.taxAmount,
        totalAmount: updatedInvoice.totalAmount,
        paymentStatus: updatedInvoice.paymentStatus,
        paymentReference: body.paymentReference ?? null,
      };

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: body.action === "MARK_PAID" ? "INVOICE_MARKED_PAID" : "INVOICE_ERP_HANDOFF",
        entityType: "INVOICE",
        entityId: invoice.id,
        beforeState: {
          status: invoice.status,
          paymentStatus: invoice.paymentStatus,
          erpHandoffRef: invoice.erpHandoffRef,
        },
        afterState: {
          status: updatedInvoice.status,
          paymentStatus: updatedInvoice.paymentStatus,
          erpHandoffRef: updatedInvoice.erpHandoffRef,
          erpSystem: body.erpSystem,
          paymentReference: body.paymentReference ?? null,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      await createNotifications(tx, {
        tenantId: user.tenantId,
        userIds: [invoice.uploadedBy, invoice.approvedBy ?? ""].filter(Boolean),
        title:
          body.action === "MARK_PAID"
            ? `Invoice ${invoice.internalInvoiceNumber} Marked Paid`
            : `Invoice ${invoice.internalInvoiceNumber} Handed Off to ERP`,
        message:
          body.action === "MARK_PAID"
            ? `Invoice ${invoice.internalInvoiceNumber} has been settled as PAID (Ref: ${erpHandoffRef}).`
            : `Invoice ${invoice.internalInvoiceNumber} has been handed off to ${body.erpSystem} (Ref: ${erpHandoffRef}).`,
        type: body.action === "MARK_PAID" ? "INVOICE_PAID" : "INVOICE_ERP_HANDOFF",
        entityType: "INVOICE",
        entityId: invoice.id,
      });

      return ok(
        {
          invoice: updatedInvoice,
          erpPayload,
        },
        { requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
