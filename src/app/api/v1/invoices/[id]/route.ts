import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { assertSupplierScope, withAuthorizedTenant } from "@/server/auth/guard";
import {
  documentRecords,
  goodsReceiptItems,
  goodsReceipts,
  invoiceItems,
  invoiceMatches,
  invoices,
  poItems,
  products,
  purchaseOrders,
  suppliers,
  users,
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
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid Invoice ID.", 400);
    }

    return await withAuthorizedTenant(req, "invoices:read", async ({ user, tx }) => {
      const [invoice] = await tx
        .select()
        .from(invoices)
        .where(and(eq(invoices.id, parsedId.data), eq(invoices.tenantId, user.tenantId)));

      if (!invoice) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Invoice not found.", 404);
      }

      if (user.role === "SUPPLIER") {
        assertSupplierScope(user, invoice.supplierId);
      }

      const [supplier] = await tx
        .select({
          id: suppliers.id,
          supplierCode: suppliers.supplierCode,
          legalName: suppliers.legalName,
          tradeName: suppliers.tradeName,
          gstin: suppliers.gstin,
          email: suppliers.email,
          paymentTermsDays: suppliers.paymentTermsDays,
        })
        .from(suppliers)
        .where(and(eq(suppliers.id, invoice.supplierId), eq(suppliers.tenantId, user.tenantId)));

      const [purchaseOrder] = await tx
        .select({
          id: purchaseOrders.id,
          poNumber: purchaseOrders.poNumber,
          revisionNumber: purchaseOrders.revisionNumber,
          status: purchaseOrders.status,
          currency: purchaseOrders.currency,
          subtotalAmount: purchaseOrders.subtotalAmount,
          taxAmount: purchaseOrders.taxAmount,
          totalAmount: purchaseOrders.totalAmount,
          paymentTerms: purchaseOrders.paymentTerms,
          expectedDeliveryDate: purchaseOrders.expectedDeliveryDate,
          issuedAt: purchaseOrders.issuedAt,
        })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.id, invoice.purchaseOrderId),
            eq(purchaseOrders.tenantId, user.tenantId)
          )
        );

      const poItemRows = purchaseOrder
        ? await tx
            .select({
              id: poItems.id,
              lineNumber: poItems.lineNumber,
              productId: poItems.productId,
              productSku: products.sku,
              productName: products.name,
              unit: poItems.unit,
              quantityOrdered: poItems.quantityOrdered,
              quantityReceived: poItems.quantityReceived,
              unitPrice: poItems.unitPrice,
              taxRate: poItems.taxRate,
              taxAmount: poItems.taxAmount,
              lineTotal: poItems.lineTotal,
            })
            .from(poItems)
            .leftJoin(products, eq(poItems.productId, products.id))
            .where(
              and(
                eq(poItems.purchaseOrderId, purchaseOrder.id),
                eq(poItems.tenantId, user.tenantId)
              )
            )
            .orderBy(asc(poItems.lineNumber))
        : [];

      const items = await tx
        .select({
          id: invoiceItems.id,
          invoiceId: invoiceItems.invoiceId,
          poItemId: invoiceItems.poItemId,
          productId: invoiceItems.productId,
          productSku: products.sku,
          productName: products.name,
          description: invoiceItems.description,
          quantity: invoiceItems.quantity,
          unitPrice: invoiceItems.unitPrice,
          taxRate: invoiceItems.taxRate,
          taxAmount: invoiceItems.taxAmount,
          lineTotal: invoiceItems.lineTotal,
        })
        .from(invoiceItems)
        .leftJoin(products, eq(invoiceItems.productId, products.id))
        .where(and(eq(invoiceItems.invoiceId, invoice.id), eq(invoiceItems.tenantId, user.tenantId)));

      const grnRows = purchaseOrder
        ? await tx
            .select({
              id: goodsReceipts.id,
              grnNumber: goodsReceipts.grnNumber,
              purchaseOrderId: goodsReceipts.purchaseOrderId,
              warehouseId: goodsReceipts.warehouseId,
              deliveryChallanNumber: goodsReceipts.deliveryChallanNumber,
              status: goodsReceipts.status,
              receivedAt: goodsReceipts.receivedAt,
              postedAt: goodsReceipts.postedAt,
            })
            .from(goodsReceipts)
            .where(
              and(
                eq(goodsReceipts.tenantId, user.tenantId),
                eq(goodsReceipts.purchaseOrderId, purchaseOrder.id),
                eq(goodsReceipts.status, "POSTED")
              )
            )
            .orderBy(desc(goodsReceipts.postedAt))
        : [];

      const grnIds = grnRows.map((g) => g.id);
      const grnItemRows =
        grnIds.length > 0
          ? await tx
              .select({
                id: goodsReceiptItems.id,
                goodsReceiptId: goodsReceiptItems.goodsReceiptId,
                poItemId: goodsReceiptItems.poItemId,
                productId: goodsReceiptItems.productId,
                quantityReceived: goodsReceiptItems.quantityReceived,
                quantityAccepted: goodsReceiptItems.quantityAccepted,
                quantityDamaged: goodsReceiptItems.quantityDamaged,
                quantityRejected: goodsReceiptItems.quantityRejected,
              })
              .from(goodsReceiptItems)
              .where(
                and(
                  eq(goodsReceiptItems.tenantId, user.tenantId),
                  inArray(goodsReceiptItems.goodsReceiptId, grnIds)
                )
              )
          : [];

      const grnItemsByGrnId = new Map<string, (typeof grnItemRows)[number][]>();
      for (const item of grnItemRows) {
        const list = grnItemsByGrnId.get(item.goodsReceiptId) ?? [];
        list.push(item);
        grnItemsByGrnId.set(item.goodsReceiptId, list);
      }

      const postedGrns = grnRows.map((g) => ({
        ...g,
        items: grnItemsByGrnId.get(g.id) ?? [],
      }));

      const matches = await tx
        .select()
        .from(invoiceMatches)
        .where(
          and(eq(invoiceMatches.invoiceId, invoice.id), eq(invoiceMatches.tenantId, user.tenantId))
        )
        .orderBy(desc(invoiceMatches.createdAt));

      const documentRecord = invoice.documentRecordId
        ? (
            await tx
              .select()
              .from(documentRecords)
              .where(
                and(
                  eq(documentRecords.id, invoice.documentRecordId),
                  eq(documentRecords.tenantId, user.tenantId)
                )
              )
          )[0] ?? null
        : null;

      const userIds = [invoice.uploadedBy, invoice.approvedBy].filter(
        (v): v is string => Boolean(v)
      );
      const userRows =
        userIds.length > 0
          ? await tx
              .select({
                id: users.id,
                fullName: users.fullName,
                email: users.email,
              })
              .from(users)
              .where(inArray(users.id, userIds))
          : [];
      const userMap = new Map(userRows.map((u) => [u.id, u]));

      return ok(
        {
          invoice,
          items,
          purchaseOrder: purchaseOrder ?? null,
          poItems: poItemRows,
          supplier: supplier ?? null,
          postedGrns,
          invoiceMatches: matches,
          documentRecord,
          uploadedByUser: userMap.get(invoice.uploadedBy) ?? null,
          approvedByUser: invoice.approvedBy ? userMap.get(invoice.approvedBy) ?? null : null,
        },
        { requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
