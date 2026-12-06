import { NextResponse } from "next/server";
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
  tenants,
  users,
  warehouses,
} from "@/server/db/schema";
import { AppError, fail, getRequestId } from "@/server/http/response";
import { generatePurchaseOrderPdf } from "@/server/modules/purchase-orders/po-pdf";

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

    const { pdfBuffer, filename } = await withAuthorizedTenant(
      req,
      "po:read",
      async ({ user, tx }) => {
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
            departmentId: requisitions.departmentId,
          })
          .from(requisitions)
          .where(
            and(eq(requisitions.id, po.requisitionId), eq(requisitions.tenantId, user.tenantId))
          );

        if (requisition) {
          assertDepartmentScope(user, requisition.departmentId);
        }

        const [tenant] = await tx
          .select({
            name: tenants.name,
            gstin: tenants.gstin,
            pan: tenants.pan,
          })
          .from(tenants)
          .where(eq(tenants.id, user.tenantId));

        const [supplier] = await tx
          .select({
            supplierCode: suppliers.supplierCode,
            legalName: suppliers.legalName,
            tradeName: suppliers.tradeName,
            gstin: suppliers.gstin,
            email: suppliers.email,
            phone: suppliers.phone,
            addresses: suppliers.addresses,
          })
          .from(suppliers)
          .where(and(eq(suppliers.id, po.supplierId), eq(suppliers.tenantId, user.tenantId)));

        const [warehouse] = await tx
          .select({
            code: warehouses.code,
            name: warehouses.name,
            address: warehouses.address,
          })
          .from(warehouses)
          .where(and(eq(warehouses.id, po.warehouseId), eq(warehouses.tenantId, user.tenantId)));

        const rfq = po.rfqId
          ? (
              await tx
                .select({ rfqNumber: rfqs.rfqNumber })
                .from(rfqs)
                .where(and(eq(rfqs.id, po.rfqId), eq(rfqs.tenantId, user.tenantId)))
            )[0] ?? null
          : null;

        const quotation = po.quotationId
          ? (
              await tx
                .select({ quoteNumber: quotations.quoteNumber })
                .from(quotations)
                .where(
                  and(eq(quotations.id, po.quotationId), eq(quotations.tenantId, user.tenantId))
                )
            )[0] ?? null
          : null;

        const items = await tx
          .select({
            lineNumber: poItems.lineNumber,
            sku: products.sku,
            productName: products.name,
            hsnSacCode: products.hsnSacCode,
            quantityOrdered: poItems.quantityOrdered,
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

        const [creator] = await tx
          .select({ fullName: users.fullName })
          .from(users)
          .where(eq(users.id, po.createdBy));

        const approver = po.approvedBy
          ? (
              await tx
                .select({ fullName: users.fullName })
                .from(users)
                .where(eq(users.id, po.approvedBy))
            )[0] ?? null
          : null;

        const buffer = await generatePurchaseOrderPdf({
          poNumber: po.poNumber,
          revisionNumber: po.revisionNumber,
          status: po.status,
          currency: po.currency,
          createdAt: po.createdAt,
          expectedDeliveryDate: po.expectedDeliveryDate,
          subtotalAmount: po.subtotalAmount,
          taxAmount: po.taxAmount,
          freightAmount: po.freightAmount,
          additionalCharges: po.additionalCharges,
          totalAmount: po.totalAmount,
          deliveryTerms: po.deliveryTerms,
          paymentTerms: po.paymentTerms,
          prNumber: requisition?.prNumber ?? null,
          rfqNumber: rfq?.rfqNumber ?? null,
          quoteNumber: quotation?.quoteNumber ?? null,
          tenant: tenant ?? { name: user.tenantName },
          supplier: supplier ?? {
            supplierCode: "N/A",
            legalName: "Supplier",
            email: "N/A",
          },
          warehouse: warehouse ?? {
            code: "WH",
            name: "Designated Warehouse",
          },
          createdByName: creator?.fullName ?? null,
          approvedByName: approver?.fullName ?? null,
          approvedAt: po.approvedAt,
          issuedAt: po.issuedAt,
          items,
        });

        return {
          pdfBuffer: buffer,
          filename: `${po.poNumber}-rev${po.revisionNumber}.pdf`,
        };
      }
    );

    return new NextResponse(new Uint8Array(pdfBuffer), {
      status: 200,
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(pdfBuffer.length),
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
