import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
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

    return await withAuthorizedTenant(req, "rfqs:read", async ({ user, tx }) => {
      const [rfq] = await tx
        .select()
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
            "Access restricted to RFQs your supplier organization is invited to.",
            403
          );
        }
      }

      const [requisition] = await tx
        .select({
          id: requisitions.id,
          prNumber: requisitions.prNumber,
          title: requisitions.title,
          justification: requisitions.justification,
          requiredDeliveryDate: requisitions.requiredDeliveryDate,
          currency: requisitions.currency,
          estimatedTotal: requisitions.estimatedTotal,
          status: requisitions.status,
          warehouseId: requisitions.warehouseId,
          departmentId: requisitions.departmentId,
        })
        .from(requisitions)
        .where(
          and(
            eq(requisitions.id, rfq.requisitionId),
            eq(requisitions.tenantId, user.tenantId)
          )
        );

      const reqItems = await tx
        .select({
          id: requisitionItems.id,
          lineNumber: requisitionItems.lineNumber,
          productId: requisitionItems.productId,
          sku: products.sku,
          productName: products.name,
          hsnSacCode: products.hsnSacCode,
          defaultTaxRate: products.defaultTaxRate,
          description: requisitionItems.description,
          quantity: requisitionItems.quantity,
          unit: requisitionItems.unit,
          estimatedUnitPrice: requisitionItems.estimatedUnitPrice,
          estimatedLineTotal: requisitionItems.estimatedLineTotal,
        })
        .from(requisitionItems)
        .innerJoin(products, eq(requisitionItems.productId, products.id))
        .where(
          and(
            eq(requisitionItems.tenantId, user.tenantId),
            eq(requisitionItems.requisitionId, rfq.requisitionId)
          )
        )
        .orderBy(asc(requisitionItems.lineNumber));

      const invitedSuppliersConditions = [
        eq(rfqSuppliers.tenantId, user.tenantId),
        eq(rfqSuppliers.rfqId, id),
      ];
      if (user.role === "SUPPLIER" && user.supplierId) {
        invitedSuppliersConditions.push(eq(rfqSuppliers.supplierId, user.supplierId));
      }

      const invitedSuppliers = await tx
        .select({
          id: rfqSuppliers.id,
          supplierId: rfqSuppliers.supplierId,
          supplierCode: suppliers.supplierCode,
          legalName: suppliers.legalName,
          tradeName: suppliers.tradeName,
          email: suppliers.email,
          gstin: suppliers.gstin,
          performanceScore: suppliers.performanceScore,
          invitedAt: rfqSuppliers.invitedAt,
          responseStatus: rfqSuppliers.responseStatus,
        })
        .from(rfqSuppliers)
        .innerJoin(suppliers, eq(rfqSuppliers.supplierId, suppliers.id))
        .where(and(...invitedSuppliersConditions));

      // SUPPLIER sees ONLY their own quotation; internal procurement sees all
      const quotationConditions = [
        eq(quotations.tenantId, user.tenantId),
        eq(quotations.rfqId, id),
      ];
      if (user.role === "SUPPLIER" && user.supplierId) {
        quotationConditions.push(eq(quotations.supplierId, user.supplierId));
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
        .where(and(...quotationConditions))
        .orderBy(desc(quotations.submittedAt));

      const quoteIds = quoteRows.map((q) => q.id);
      const quoteItemRows =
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

      const itemsByQuote = new Map<string, typeof quoteItemRows>();
      for (const item of quoteItemRows) {
        const list = itemsByQuote.get(item.quotationId) ?? [];
        list.push(item);
        itemsByQuote.set(item.quotationId, list);
      }

      const enrichedQuotations = quoteRows.map((q) => ({
        ...q,
        items: itemsByQuote.get(q.id) ?? [],
      }));

      const isSupplier = user.role === "SUPPLIER";
      const wonBySupplier =
        isSupplier &&
        Boolean(
          rfq.awardedQuotationId &&
            enrichedQuotations.some((q) => q.id === rfq.awardedQuotationId)
        );

      const safeRequisition = requisition
        ? isSupplier
          ? {
              ...requisition,
              estimatedTotal: null,
            }
          : requisition
        : null;

      const safeReqItems = isSupplier
        ? reqItems.map((item) => ({
            ...item,
            estimatedUnitPrice: null,
            estimatedLineTotal: null,
          }))
        : reqItems;

      const safeRfq = isSupplier
        ? {
            ...rfq,
            createdBy: undefined,
            awardedQuotationId: wonBySupplier ? rfq.awardedQuotationId : null,
            awardOutcome:
              rfq.status === "AWARDED"
                ? wonBySupplier
                  ? "AWARDED_TO_YOU"
                  : "AWARDED_TO_ANOTHER_VENDOR"
                : null,
          }
        : rfq;

      return ok(
        {
          ...safeRfq,
          requisition: safeRequisition,
          items: safeReqItems,
          invitedSuppliers,
          quotations: enrichedQuotations,
        },
        { requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
