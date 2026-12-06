import { and, asc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { dec, money } from "@/lib/decimal";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import {
  poItems,
  products,
  purchaseOrders,
  quotationItems,
  quotations,
  requisitionItems,
  requisitions,
  rfqSuppliers,
  rfqs,
  suppliers,
} from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";
import { generateNextDocNumber } from "@/server/modules/shared/doc-number";

const awardRfqSchema = z.object({
  quotationId: z.string().uuid(),
  deliveryTerms: z.string().trim().min(2).max(500).optional(),
  paymentTerms: z.string().trim().min(2).max(200).optional(),
  expectedDeliveryDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "expectedDeliveryDate must be YYYY-MM-DD.")
    .optional(),
  initialPoStatus: z.enum(["DRAFT", "PENDING_APPROVAL"]).default("PENDING_APPROVAL"),
  notes: z.string().trim().max(1000).optional(),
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
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid RFQ ID.", 400);
    }

    const body = await parseJsonBody(req, awardRfqSchema);

    return await withAuthorizedTenant(req, "quotations:award", async ({ user, tx }) => {
      const [rfq] = await tx
        .select()
        .from(rfqs)
        .where(and(eq(rfqs.id, parsedId.data), eq(rfqs.tenantId, user.tenantId)));

      if (!rfq) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "RFQ not found in this organization.", 404);
      }

      if (rfq.status !== "PUBLISHED" && rfq.status !== "EVALUATION") {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `RFQ '${rfq.rfqNumber}' in status '${rfq.status}' cannot be awarded.`,
          400
        );
      }

      const [winningQuote] = await tx
        .select()
        .from(quotations)
        .where(
          and(
            eq(quotations.id, body.quotationId),
            eq(quotations.rfqId, rfq.id),
            eq(quotations.tenantId, user.tenantId)
          )
        );

      if (!winningQuote) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND,
          "Selected quotation not found for this RFQ.",
          404
        );
      }

      if (winningQuote.status !== "SUBMITTED" && winningQuote.status !== "SHORTLISTED") {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Quotation '${winningQuote.quoteNumber}' in status '${winningQuote.status}' cannot be awarded.`,
          400
        );
      }

      const [supplier] = await tx
        .select()
        .from(suppliers)
        .where(
          and(
            eq(suppliers.id, winningQuote.supplierId),
            eq(suppliers.tenantId, user.tenantId)
          )
        );

      if (!supplier) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Supplier not found.", 404);
      }

      if (supplier.verificationStatus === "SUSPENDED" || supplier.verificationStatus === "REJECTED") {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Cannot award supplier '${supplier.legalName}' with status '${supplier.verificationStatus}'.`,
          400
        );
      }

      const [requisition] = await tx
        .select()
        .from(requisitions)
        .where(
          and(
            eq(requisitions.id, rfq.requisitionId),
            eq(requisitions.tenantId, user.tenantId)
          )
        );

      if (!requisition) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Linked requisition not found.", 404);
      }

      const quoteItems = await tx
        .select({
          item: quotationItems,
          reqLineNumber: requisitionItems.lineNumber,
          reqUnit: requisitionItems.unit,
          productUom: products.unitOfMeasure,
        })
        .from(quotationItems)
        .innerJoin(products, eq(quotationItems.productId, products.id))
        .leftJoin(requisitionItems, eq(quotationItems.requisitionItemId, requisitionItems.id))
        .where(
          and(
            eq(quotationItems.quotationId, winningQuote.id),
            eq(quotationItems.tenantId, user.tenantId)
          )
        )
        .orderBy(asc(requisitionItems.lineNumber));

      let subtotalDec = dec(0);
      let taxDec = dec(0);
      if (quoteItems.length > 0) {
        for (const row of quoteItems) {
          subtotalDec = subtotalDec.plus(dec(row.item.quantity).times(dec(row.item.unitPrice)));
          taxDec = taxDec.plus(dec(row.item.taxAmount));
        }
      }
      if (subtotalDec.isZero() && dec(winningQuote.subtotalAmount).gt(0)) {
        subtotalDec = dec(winningQuote.subtotalAmount);
        taxDec = dec(winningQuote.taxAmount);
      }

      const freightDec = dec(winningQuote.freightAmount);
      const additionalDec = dec(winningQuote.additionalCharges);
      const totalLandedDec = subtotalDec.plus(taxDec).plus(freightDec).plus(additionalDec);

      // 1. Update winning quotation and reject competing quotes
      const [updatedWinningQuote] = await tx
        .update(quotations)
        .set({
          status: "AWARDED",
          subtotalAmount: subtotalDec.toFixed(4),
          taxAmount: taxDec.toFixed(4),
          totalLandedCost: totalLandedDec.toFixed(4),
        })
        .where(and(eq(quotations.id, winningQuote.id), eq(quotations.tenantId, user.tenantId)))
        .returning();

      await tx
        .update(quotations)
        .set({ status: "REJECTED" })
        .where(
          and(
            eq(quotations.rfqId, rfq.id),
            eq(quotations.tenantId, user.tenantId),
            ne(quotations.id, winningQuote.id),
            ne(quotations.status, "DRAFT")
          )
        );

      // Update rfq_suppliers response status
      await tx
        .update(rfqSuppliers)
        .set({ responseStatus: "AWARDED" })
        .where(
          and(
            eq(rfqSuppliers.rfqId, rfq.id),
            eq(rfqSuppliers.supplierId, winningQuote.supplierId),
            eq(rfqSuppliers.tenantId, user.tenantId)
          )
        );

      await tx
        .update(rfqSuppliers)
        .set({ responseStatus: "REJECTED" })
        .where(
          and(
            eq(rfqSuppliers.rfqId, rfq.id),
            ne(rfqSuppliers.supplierId, winningQuote.supplierId),
            eq(rfqSuppliers.tenantId, user.tenantId),
            inArray(rfqSuppliers.responseStatus, ["QUOTED", "SUBMITTED"])
          )
        );

      // 2. Update RFQ to AWARDED
      const [updatedRfq] = await tx
        .update(rfqs)
        .set({
          status: "AWARDED",
          awardedQuotationId: winningQuote.id,
          updatedAt: new Date(),
        })
        .where(and(eq(rfqs.id, rfq.id), eq(rfqs.tenantId, user.tenantId)))
        .returning();

      // 3. Create Purchase Order from awarded quotation
      const poNumber = await generateNextDocNumber(
        tx,
        user.tenantId,
        "PO",
        "purchase_orders",
        "po_number"
      );

      const leadDays = Math.max(0, winningQuote.deliveryLeadDays);
      const expectedDeliveryDate =
        body.expectedDeliveryDate ??
        new Date(Date.now() + leadDays * 86_400_000).toISOString().slice(0, 10);

      const [createdPo] = await tx
        .insert(purchaseOrders)
        .values({
          tenantId: user.tenantId,
          poNumber,
          revisionNumber: 1,
          parentPoId: null,
          requisitionId: requisition.id,
          rfqId: rfq.id,
          quotationId: winningQuote.id,
          supplierId: winningQuote.supplierId,
          warehouseId: requisition.warehouseId,
          currency: winningQuote.currency,
          subtotalAmount: subtotalDec.toFixed(4),
          taxAmount: taxDec.toFixed(4),
          freightAmount: money(freightDec),
          additionalCharges: money(additionalDec),
          totalAmount: totalLandedDec.toFixed(4),
          deliveryTerms:
            body.deliveryTerms ??
            (body.notes || winningQuote.notes || "Standard Delivery at Designated Warehouse"),
          paymentTerms: body.paymentTerms ?? winningQuote.paymentTerms,
          expectedDeliveryDate,
          status: body.initialPoStatus,
          createdBy: user.userId,
        })
        .returning();

      const insertedPoItems =
        quoteItems.length > 0
          ? await tx
              .insert(poItems)
              .values(
                quoteItems.map((row, idx) => ({
                  tenantId: user.tenantId,
                  purchaseOrderId: createdPo.id,
                  lineNumber: row.reqLineNumber ?? idx + 1,
                  productId: row.item.productId,
                  quantityOrdered: money(row.item.quantity),
                  quantityReceived: money(0),
                  unit: row.reqUnit || row.productUom || "UNIT",
                  unitPrice: money(row.item.unitPrice),
                  taxRate: money(row.item.taxRate),
                  taxAmount: money(row.item.taxAmount),
                  lineTotal: money(row.item.lineTotal),
                }))
              )
              .returning()
          : [];

      // 4. Transition Requisition status to PO_ISSUED
      const prevReqStatus = requisition.status;
      if (prevReqStatus !== "PO_ISSUED" && prevReqStatus !== "CLOSED") {
        await tx
          .update(requisitions)
          .set({ status: "PO_ISSUED", updatedAt: new Date() })
          .where(and(eq(requisitions.id, requisition.id), eq(requisitions.tenantId, user.tenantId)));
      }

      const ipAddress = getClientIp(req);

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "RFQ_AWARDED",
        entityType: "RFQ",
        entityId: rfq.id,
        beforeState: { status: rfq.status, awardedQuotationId: rfq.awardedQuotationId },
        afterState: {
          status: updatedRfq.status,
          awardedQuotationId: updatedRfq.awardedQuotationId,
          supplierId: supplier.id,
          totalLandedCost: totalLandedDec.toFixed(4),
        },
        ipAddress,
        requestId,
      });

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "PURCHASE_ORDER_CREATED",
        entityType: "PURCHASE_ORDER",
        entityId: createdPo.id,
        afterState: {
          poNumber: createdPo.poNumber,
          revisionNumber: createdPo.revisionNumber,
          status: createdPo.status,
          totalAmount: createdPo.totalAmount,
          supplierId: createdPo.supplierId,
          quotationId: createdPo.quotationId,
        },
        ipAddress,
        requestId,
      });

      if (prevReqStatus !== "PO_ISSUED" && prevReqStatus !== "CLOSED") {
        await recordAudit(tx, {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          actorRole: user.role,
          action: "REQUISITION_PO_ISSUED",
          entityType: "REQUISITION",
          entityId: requisition.id,
          beforeState: { status: prevReqStatus },
          afterState: { status: "PO_ISSUED", purchaseOrderId: createdPo.id },
          ipAddress,
          requestId,
        });
      }

      await createNotifications(tx, {
        tenantId: user.tenantId,
        userIds: [requisition.requesterId],
        title: `RFQ ${rfq.rfqNumber} Awarded`,
        message: `Supplier ${supplier.legalName} was awarded for ${requisition.prNumber}. Purchase Order ${createdPo.poNumber} has been generated (${createdPo.status}).`,
        type: "RFQ_AWARDED",
        entityType: "PURCHASE_ORDER",
        entityId: createdPo.id,
      });

      return ok(
        {
          rfq: updatedRfq,
          awardedQuotation: updatedWinningQuote,
          purchaseOrder: createdPo,
          poItems: insertedPoItems,
        },
        { status: 201, requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
