import { and, asc, eq } from "drizzle-orm";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import {
  assertDepartmentScope,
  assertSupplierScope,
  withAuthorizedTenant,
} from "@/server/auth/guard";
import {
  poItems,
  products,
  purchaseOrders,
  quotations,
  requisitions,
  rfqs,
  suppliers,
  users,
  warehouses,
} from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";

export async function GET(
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

    return await withAuthorizedTenant(req, "po:read", async ({ user, tx }) => {
      const [po] = await tx
        .select()
        .from(purchaseOrders)
        .where(
          and(eq(purchaseOrders.id, parsedId.data), eq(purchaseOrders.tenantId, user.tenantId))
        );

      if (!po) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase Order not found.", 404);
      }

      if (user.role === "SUPPLIER") {
        assertSupplierScope(user, po.supplierId);
      }

      const [requisition] = await tx
        .select({
          id: requisitions.id,
          prNumber: requisitions.prNumber,
          title: requisitions.title,
          departmentId: requisitions.departmentId,
          requiredDeliveryDate: requisitions.requiredDeliveryDate,
          status: requisitions.status,
          budgetId: requisitions.budgetId,
        })
        .from(requisitions)
        .where(
          and(eq(requisitions.id, po.requisitionId), eq(requisitions.tenantId, user.tenantId))
        );

      if (requisition) {
        assertDepartmentScope(user, requisition.departmentId);
      }

      const [supplier] = await tx
        .select({
          id: suppliers.id,
          supplierCode: suppliers.supplierCode,
          legalName: suppliers.legalName,
          tradeName: suppliers.tradeName,
          gstin: suppliers.gstin,
          pan: suppliers.pan,
          email: suppliers.email,
          phone: suppliers.phone,
          addresses: suppliers.addresses,
          paymentTermsDays: suppliers.paymentTermsDays,
          verificationStatus: suppliers.verificationStatus,
          performanceScore: suppliers.performanceScore,
        })
        .from(suppliers)
        .where(and(eq(suppliers.id, po.supplierId), eq(suppliers.tenantId, user.tenantId)));

      const [warehouse] = await tx
        .select({
          id: warehouses.id,
          code: warehouses.code,
          name: warehouses.name,
          address: warehouses.address,
        })
        .from(warehouses)
        .where(and(eq(warehouses.id, po.warehouseId), eq(warehouses.tenantId, user.tenantId)));

      const rfq = po.rfqId
        ? (
            await tx
              .select({
                id: rfqs.id,
                rfqNumber: rfqs.rfqNumber,
                title: rfqs.title,
                status: rfqs.status,
              })
              .from(rfqs)
              .where(and(eq(rfqs.id, po.rfqId), eq(rfqs.tenantId, user.tenantId)))
          )[0] ?? null
        : null;

      const quotation = po.quotationId
        ? (
            await tx
              .select({
                id: quotations.id,
                quoteNumber: quotations.quoteNumber,
                deliveryLeadDays: quotations.deliveryLeadDays,
                warrantyMonths: quotations.warrantyMonths,
                paymentTerms: quotations.paymentTerms,
                totalLandedCost: quotations.totalLandedCost,
                comparisonScore: quotations.comparisonScore,
              })
              .from(quotations)
              .where(
                and(eq(quotations.id, po.quotationId), eq(quotations.tenantId, user.tenantId))
              )
          )[0] ?? null
        : null;

      const items = await tx
        .select({
          id: poItems.id,
          lineNumber: poItems.lineNumber,
          productId: poItems.productId,
          productSku: products.sku,
          productName: products.name,
          hsnSacCode: products.hsnSacCode,
          unitOfMeasure: products.unitOfMeasure,
          quantityOrdered: poItems.quantityOrdered,
          quantityReceived: poItems.quantityReceived,
          unit: poItems.unit,
          unitPrice: poItems.unitPrice,
          taxRate: poItems.taxRate,
          taxAmount: poItems.taxAmount,
          lineTotal: poItems.lineTotal,
        })
        .from(poItems)
        .innerJoin(products, eq(poItems.productId, products.id))
        .where(and(eq(poItems.purchaseOrderId, po.id), eq(poItems.tenantId, user.tenantId)))
        .orderBy(asc(poItems.lineNumber));

      const [createdByUser] = await tx
        .select({ id: users.id, fullName: users.fullName, email: users.email })
        .from(users)
        .where(eq(users.id, po.createdBy));

      const approvedByUser = po.approvedBy
        ? (
            await tx
              .select({ id: users.id, fullName: users.fullName, email: users.email })
              .from(users)
              .where(eq(users.id, po.approvedBy))
          )[0] ?? null
        : null;

      const revisions = await tx
        .select({
          id: purchaseOrders.id,
          poNumber: purchaseOrders.poNumber,
          revisionNumber: purchaseOrders.revisionNumber,
          parentPoId: purchaseOrders.parentPoId,
          status: purchaseOrders.status,
          totalAmount: purchaseOrders.totalAmount,
          expectedDeliveryDate: purchaseOrders.expectedDeliveryDate,
          paymentTerms: purchaseOrders.paymentTerms,
          deliveryTerms: purchaseOrders.deliveryTerms,
          approvedAt: purchaseOrders.approvedAt,
          issuedAt: purchaseOrders.issuedAt,
          createdAt: purchaseOrders.createdAt,
        })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.tenantId, user.tenantId),
            eq(purchaseOrders.poNumber, po.poNumber)
          )
        )
        .orderBy(asc(purchaseOrders.revisionNumber));

      return ok(
        {
          ...po,
          items,
          supplier: supplier ?? null,
          warehouse: warehouse ?? null,
          requisition: requisition ?? null,
          rfq,
          quotation,
          createdByUser: createdByUser ?? null,
          approvedByUser,
          revisions,
        },
        { requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
