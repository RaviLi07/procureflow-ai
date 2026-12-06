import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { calcLineTax, cmpDecimal, dec, money, qty, sumMoney } from "@/lib/decimal";
import {
  parseJsonBody,
  requirePermission,
  withAuthorizedTenant,
} from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import {
  products,
  quotationItems,
  quotations,
  requisitionItems,
  requisitions,
  rfqs,
  rfqSuppliers,
  suppliers,
} from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";
import { generateNextDocNumber } from "@/server/modules/shared/doc-number";

const quotationLineSchema = z.object({
  requisitionItemId: z.string().uuid(),
  productId: z.string().uuid().optional(),
  quantity: z.union([z.number(), z.string()]).optional(),
  unitPrice: z.union([z.number(), z.string()]),
  taxRate: z.union([z.number(), z.string()]).default("18"),
});

const submitQuotationSchema = z
  .object({
    supplierId: z.string().uuid().optional(),
    currency: z.string().trim().length(3).optional(),
    freightAmount: z.union([z.number(), z.string()]).default("0"),
    additionalCharges: z.union([z.number(), z.string()]).default("0"),
    deliveryLeadDays: z.coerce.number().int().min(1).max(3650),
    paymentTerms: z.string().trim().min(2).max(200),
    warrantyMonths: z.coerce.number().int().min(0).max(240).default(0),
    validUntil: z.string().trim().min(8).max(40),
    notes: z.string().trim().max(2000).optional().nullable(),
    items: z.array(quotationLineSchema).min(1).optional(),
    quotationItems: z.array(quotationLineSchema).min(1).optional(),
  })
  .refine((data) => Boolean((data.items && data.items.length > 0) || (data.quotationItems && data.quotationItems.length > 0)), {
    message: "At least one quotation line item is required.",
  });

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    if (!uuidSchema.safeParse(id).success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid RFQ id.", 400);
    }

    return await withAuthorizedTenant(
      req,
      ["quotations:read", "rfqs:read"],
      async ({ user, tx }) => {
        const [rfq] = await tx
          .select({ id: rfqs.id })
          .from(rfqs)
          .where(and(eq(rfqs.id, id), eq(rfqs.tenantId, user.tenantId)));

        if (!rfq) {
          throw new AppError(ERROR_CODES.NOT_FOUND, "RFQ not found.", 404);
        }

        if (user.role === "SUPPLIER") {
          if (!user.supplierId) {
            throw new AppError(
              ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
              "Supplier profile not linked to your account.",
              403
            );
          }
          const [invitation] = await tx
            .select({ id: rfqSuppliers.id })
            .from(rfqSuppliers)
            .where(
              and(
                eq(rfqSuppliers.tenantId, user.tenantId),
                eq(rfqSuppliers.rfqId, id),
                eq(rfqSuppliers.supplierId, user.supplierId)
              )
            );
          if (!invitation) {
            throw new AppError(
              ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
              "You are not invited to this RFQ.",
              403
            );
          }
        }

        const conditions = [
          eq(quotations.tenantId, user.tenantId),
          eq(quotations.rfqId, id),
        ];
        if (user.role === "SUPPLIER" && user.supplierId) {
          conditions.push(eq(quotations.supplierId, user.supplierId));
        }

        const quoteRows = await tx
          .select({
            id: quotations.id,
            quoteNumber: quotations.quoteNumber,
            rfqId: quotations.rfqId,
            supplierId: quotations.supplierId,
            supplierCode: suppliers.supplierCode,
            supplierName: suppliers.legalName,
            currency: quotations.currency,
            subtotalAmount: quotations.subtotalAmount,
            taxAmount: quotations.taxAmount,
            freightAmount: quotations.freightAmount,
            additionalCharges: quotations.additionalCharges,
            totalLandedCost: quotations.totalLandedCost,
            deliveryLeadDays: quotations.deliveryLeadDays,
            paymentTerms: quotations.paymentTerms,
            warrantyMonths: quotations.warrantyMonths,
            validUntil: quotations.validUntil,
            status: quotations.status,
            comparisonScore: quotations.comparisonScore,
            notes: quotations.notes,
            submittedAt: quotations.submittedAt,
            createdAt: quotations.createdAt,
          })
          .from(quotations)
          .innerJoin(suppliers, eq(quotations.supplierId, suppliers.id))
          .where(and(...conditions))
          .orderBy(desc(quotations.submittedAt));

        const quoteIds = quoteRows.map((q) => q.id);
        const itemRows =
          quoteIds.length > 0
            ? await tx
                .select({
                  id: quotationItems.id,
                  quotationId: quotationItems.quotationId,
                  requisitionItemId: quotationItems.requisitionItemId,
                  productId: quotationItems.productId,
                  sku: products.sku,
                  productName: products.name,
                  quantity: quotationItems.quantity,
                  unitPrice: quotationItems.unitPrice,
                  taxRate: quotationItems.taxRate,
                  taxAmount: quotationItems.taxAmount,
                  lineTotal: quotationItems.lineTotal,
                })
                .from(quotationItems)
                .innerJoin(products, eq(quotationItems.productId, products.id))
                .where(
                  and(
                    eq(quotationItems.tenantId, user.tenantId),
                    inArray(quotationItems.quotationId, quoteIds)
                  )
                )
            : [];

        const itemMap = new Map<string, typeof itemRows>();
        for (const item of itemRows) {
          const list = itemMap.get(item.quotationId) ?? [];
          list.push(item);
          itemMap.set(item.quotationId, list);
        }

        const result = quoteRows.map((q) => ({
          ...q,
          items: itemMap.get(q.id) ?? [],
        }));

        return ok(result, { requestId });
      }
    );
  } catch (err) {
    return fail(err, requestId);
  }
}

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

    const body = await parseJsonBody(req, submitQuotationSchema);
    const inputItems = body.items ?? body.quotationItems ?? [];

    const validUntilDate = new Date(body.validUntil);
    if (Number.isNaN(validUntilDate.getTime())) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid validUntil date.", 400);
    }
    const validUntilStr = validUntilDate.toISOString().slice(0, 10);

    return await withAuthorizedTenant(req, null, async ({ user, tx }) => {
      if (user.role === "SUPPLIER") {
        requirePermission(user, "quotations:submit");
        if (!user.supplierId) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
            "Supplier profile not linked to your account.",
            403
          );
        }
        if (body.supplierId && body.supplierId !== user.supplierId) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
            "Suppliers can only submit quotations for their own supplier profile.",
            403
          );
        }
      } else {
        requirePermission(user, ["quotations:compare", "rfqs:manage"]);
        if (!body.supplierId) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            "supplierId is required when uploading a quotation on behalf of a supplier.",
            400
          );
        }
      }

      const targetSupplierId =
        user.role === "SUPPLIER" ? user.supplierId! : body.supplierId!;

      const [rfq] = await tx
        .select()
        .from(rfqs)
        .where(and(eq(rfqs.id, id), eq(rfqs.tenantId, user.tenantId)));

      if (!rfq) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "RFQ not found.", 404);
      }

      const [invitation] = await tx
        .select()
        .from(rfqSuppliers)
        .where(
          and(
            eq(rfqSuppliers.tenantId, user.tenantId),
            eq(rfqSuppliers.rfqId, id),
            eq(rfqSuppliers.supplierId, targetSupplierId)
          )
        );

      if (!invitation) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
          "Target supplier is not invited to this RFQ.",
          403
        );
      }

      if (rfq.status !== "PUBLISHED" && rfq.status !== "EVALUATION") {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Quotations can only be submitted when RFQ is PUBLISHED or in EVALUATION (current status: ${rfq.status}).`,
          400
        );
      }

      if (user.role === "SUPPLIER" && new Date() > new Date(rfq.submissionDeadline)) {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          "RFQ submission deadline has passed.",
          400
        );
      }

      const [reqRow] = await tx
        .select({ id: requisitions.id, currency: requisitions.currency })
        .from(requisitions)
        .where(
          and(
            eq(requisitions.id, rfq.requisitionId),
            eq(requisitions.tenantId, user.tenantId)
          )
        );

      const reqItems = await tx
        .select()
        .from(requisitionItems)
        .where(
          and(
            eq(requisitionItems.tenantId, user.tenantId),
            eq(requisitionItems.requisitionId, rfq.requisitionId)
          )
        );

      const reqItemMap = new Map(reqItems.map((ri) => [ri.id, ri]));
      const seenReqItemIds = new Set<string>();

      const freightStr = money(body.freightAmount);
      const additionalChargesStr = money(body.additionalCharges);
      if (cmpDecimal(freightStr, 0) < 0 || cmpDecimal(additionalChargesStr, 0) < 0) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          "Freight amount and additional charges cannot be negative.",
          400
        );
      }

      const computedLines: Array<{
        requisitionItemId: string;
        productId: string;
        quantity: string;
        unitPrice: string;
        taxRate: string;
        subtotal: string;
        taxAmount: string;
        lineTotal: string;
      }> = [];

      for (const item of inputItems) {
        if (seenReqItemIds.has(item.requisitionItemId)) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            `Duplicate requisitionItemId '${item.requisitionItemId}' in quotation items.`,
            400
          );
        }
        seenReqItemIds.add(item.requisitionItemId);

        const reqItem = reqItemMap.get(item.requisitionItemId);
        if (!reqItem) {
          throw new AppError(
            ERROR_CODES.NOT_FOUND,
            `Requisition item '${item.requisitionItemId}' does not belong to this RFQ.`,
            404
          );
        }

        if (item.productId && item.productId !== reqItem.productId) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            `productId does not match requisition item '${item.requisitionItemId}'.`,
            400
          );
        }

        const lineQty = qty(item.quantity ?? reqItem.quantity);
        const lineUnitPrice = money(item.unitPrice);
        const lineTaxRate = dec(item.taxRate).toFixed(4);

        if (cmpDecimal(lineQty, 0) <= 0) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            "Quotation line quantity must be greater than zero.",
            400
          );
        }
        if (cmpDecimal(lineUnitPrice, 0) < 0 || cmpDecimal(lineTaxRate, 0) < 0) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            "Unit price and tax rate cannot be negative.",
            400
          );
        }

        const { subtotal, taxAmount: itemTax, lineTotal } = calcLineTax(
          lineQty,
          lineUnitPrice,
          lineTaxRate
        );

        computedLines.push({
          requisitionItemId: reqItem.id,
          productId: reqItem.productId,
          quantity: lineQty,
          unitPrice: lineUnitPrice,
          taxRate: lineTaxRate,
          subtotal,
          taxAmount: itemTax,
          lineTotal,
        });
      }

      const subtotalAmount = sumMoney(computedLines.map((l) => l.subtotal));
      const taxAmount = sumMoney(computedLines.map((l) => l.taxAmount));
      const totalLandedCost = sumMoney([
        subtotalAmount,
        taxAmount,
        freightStr,
        additionalChargesStr,
      ]);

      const quoteNumber = await generateNextDocNumber(
        tx,
        user.tenantId,
        "QT",
        "quotations",
        "quote_number"
      );

      const [createdQuotation] = await tx
        .insert(quotations)
        .values({
          tenantId: user.tenantId,
          quoteNumber,
          rfqId: id,
          supplierId: targetSupplierId,
          currency: (body.currency ?? reqRow?.currency ?? "INR").toUpperCase(),
          subtotalAmount,
          taxAmount,
          freightAmount: freightStr,
          additionalCharges: additionalChargesStr,
          totalLandedCost,
          deliveryLeadDays: body.deliveryLeadDays,
          paymentTerms: body.paymentTerms,
          warrantyMonths: body.warrantyMonths,
          validUntil: validUntilStr,
          status: "SUBMITTED",
          notes: body.notes ?? null,
        })
        .returning();

      const insertedItems = await tx
        .insert(quotationItems)
        .values(
          computedLines.map((line) => ({
            tenantId: user.tenantId,
            quotationId: createdQuotation.id,
            requisitionItemId: line.requisitionItemId,
            productId: line.productId,
            quantity: line.quantity,
            unitPrice: line.unitPrice,
            taxRate: line.taxRate,
            taxAmount: line.taxAmount,
            lineTotal: line.lineTotal,
          }))
        )
        .returning();

      await tx
        .update(rfqSuppliers)
        .set({ responseStatus: "QUOTED" })
        .where(
          and(
            eq(rfqSuppliers.tenantId, user.tenantId),
            eq(rfqSuppliers.rfqId, id),
            eq(rfqSuppliers.supplierId, targetSupplierId)
          )
        );

      const previousRfqStatus = rfq.status;
      if (rfq.status === "PUBLISHED") {
        await tx
          .update(rfqs)
          .set({
            status: "EVALUATION",
            updatedAt: new Date(),
          })
          .where(and(eq(rfqs.id, id), eq(rfqs.tenantId, user.tenantId)));
      }

      if (rfq.createdBy && rfq.createdBy !== user.userId) {
        await createNotifications(tx, {
          tenantId: user.tenantId,
          userIds: [rfq.createdBy],
          title: `Quotation Received: ${quoteNumber}`,
          message: `A quotation (${quoteNumber}) totaling ${createdQuotation.currency} ${totalLandedCost} was submitted for ${rfq.rfqNumber}.`,
          type: "QUOTATION_SUBMITTED",
          entityType: "QUOTATION",
          entityId: createdQuotation.id,
        });
      }

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "QUOTATION_SUBMITTED",
        entityType: "QUOTATION",
        entityId: createdQuotation.id,
        afterState: {
          quoteNumber: createdQuotation.quoteNumber,
          rfqId: id,
          rfqNumber: rfq.rfqNumber,
          supplierId: targetSupplierId,
          subtotalAmount,
          taxAmount,
          freightAmount: freightStr,
          additionalCharges: additionalChargesStr,
          totalLandedCost,
          rfqStatusTransition:
            previousRfqStatus === "PUBLISHED" ? "PUBLISHED -> EVALUATION" : previousRfqStatus,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(
        {
          ...createdQuotation,
          items: insertedItems,
        },
        { status: 201, requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
