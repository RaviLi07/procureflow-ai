import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { paginationQuerySchema, uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES, PO_STATUSES } from "@/lib/contracts/enums";
import { calcLineTax, dec, money } from "@/lib/decimal";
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
  rfqs,
  suppliers,
  warehouses,
} from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { generateNextDocNumber } from "@/server/modules/shared/doc-number";

const poLineItemInputSchema = z.object({
  productId: z.string().uuid(),
  quantityOrdered: z.coerce.number().positive(),
  unit: z.string().trim().min(1).max(30).optional(),
  unitPrice: z.coerce.number().nonnegative(),
  taxRate: z.coerce.number().min(0).max(100).optional(),
});

const createPoSchema = z.object({
  quotationId: z.string().uuid().optional(),
  requisitionId: z.string().uuid().optional(),
  supplierId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  freightAmount: z.coerce.number().min(0).default(0),
  additionalCharges: z.coerce.number().min(0).default(0),
  deliveryTerms: z
    .string()
    .trim()
    .min(2)
    .max(500)
    .default("Standard Delivery at Designated Warehouse"),
  paymentTerms: z.string().trim().min(2).max(200).optional(),
  expectedDeliveryDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "expectedDeliveryDate must be YYYY-MM-DD.")
    .optional(),
  status: z.enum(["DRAFT", "PENDING_APPROVAL"]).default("DRAFT"),
  items: z.array(poLineItemInputSchema).min(1).optional(),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "po:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      const statusParam = url.searchParams.get("status")?.trim() || null;
      const supplierIdParam = url.searchParams.get("supplierId")?.trim() || null;
      const requisitionIdParam = url.searchParams.get("requisitionId")?.trim() || null;

      if (supplierIdParam && !uuidSchema.safeParse(supplierIdParam).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid supplierId.", 400);
      }
      if (requisitionIdParam && !uuidSchema.safeParse(requisitionIdParam).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid requisitionId.", 400);
      }

      const conditions: SQL[] = [eq(purchaseOrders.tenantId, user.tenantId)];

      if (user.role === "SUPPLIER") {
        if (!user.supplierId) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
            "Supplier profile is not linked to this account.",
            403
          );
        }
        if (supplierIdParam && supplierIdParam !== user.supplierId) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
            "Access restricted to your own supplier purchase orders.",
            403
          );
        }
        conditions.push(eq(purchaseOrders.supplierId, user.supplierId));
      } else if (supplierIdParam) {
        conditions.push(eq(purchaseOrders.supplierId, supplierIdParam));
      }

      if (user.role === "DEPARTMENT_MANAGER" && user.departmentId) {
        conditions.push(eq(requisitions.departmentId, user.departmentId));
      }

      if (requisitionIdParam) {
        conditions.push(eq(purchaseOrders.requisitionId, requisitionIdParam));
      }

      if (statusParam) {
        const statuses = statusParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        for (const s of statuses) {
          if (!(PO_STATUSES as readonly string[]).includes(s)) {
            throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Invalid PO status '${s}'.`, 400);
          }
        }
        if (statuses.length === 1) {
          conditions.push(eq(purchaseOrders.status, statuses[0]));
        } else if (statuses.length > 1) {
          conditions.push(inArray(purchaseOrders.status, statuses));
        }
      }

      if (search) {
        const searchCond = or(
          ilike(purchaseOrders.poNumber, `%${search}%`),
          ilike(suppliers.legalName, `%${search}%`),
          ilike(requisitions.prNumber, `%${search}%`),
          ilike(warehouses.name, `%${search}%`)
        );
        if (searchCond) conditions.push(searchCond);
      }

      const whereClause = and(...conditions);

      const [{ count: total }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(purchaseOrders)
        .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
        .innerJoin(warehouses, eq(purchaseOrders.warehouseId, warehouses.id))
        .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
        .where(whereClause);

      const rows = await tx
        .select({
          id: purchaseOrders.id,
          tenantId: purchaseOrders.tenantId,
          poNumber: purchaseOrders.poNumber,
          revisionNumber: purchaseOrders.revisionNumber,
          parentPoId: purchaseOrders.parentPoId,
          requisitionId: purchaseOrders.requisitionId,
          prNumber: requisitions.prNumber,
          requisitionTitle: requisitions.title,
          rfqId: purchaseOrders.rfqId,
          rfqNumber: rfqs.rfqNumber,
          quotationId: purchaseOrders.quotationId,
          supplierId: purchaseOrders.supplierId,
          supplierCode: suppliers.supplierCode,
          supplierName: suppliers.legalName,
          warehouseId: purchaseOrders.warehouseId,
          warehouseCode: warehouses.code,
          warehouseName: warehouses.name,
          currency: purchaseOrders.currency,
          subtotalAmount: purchaseOrders.subtotalAmount,
          taxAmount: purchaseOrders.taxAmount,
          freightAmount: purchaseOrders.freightAmount,
          additionalCharges: purchaseOrders.additionalCharges,
          totalAmount: purchaseOrders.totalAmount,
          deliveryTerms: purchaseOrders.deliveryTerms,
          paymentTerms: purchaseOrders.paymentTerms,
          expectedDeliveryDate: purchaseOrders.expectedDeliveryDate,
          status: purchaseOrders.status,
          createdBy: purchaseOrders.createdBy,
          approvedBy: purchaseOrders.approvedBy,
          approvedAt: purchaseOrders.approvedAt,
          issuedAt: purchaseOrders.issuedAt,
          createdAt: purchaseOrders.createdAt,
          updatedAt: purchaseOrders.updatedAt,
        })
        .from(purchaseOrders)
        .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
        .innerJoin(warehouses, eq(purchaseOrders.warehouseId, warehouses.id))
        .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
        .leftJoin(rfqs, eq(purchaseOrders.rfqId, rfqs.id))
        .where(whereClause)
        .orderBy(desc(purchaseOrders.createdAt), desc(purchaseOrders.revisionNumber))
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      return ok(rows, {
        requestId,
        pagination: { page, pageSize, total },
      });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const body = await parseJsonBody(req, createPoSchema);

    if (!body.quotationId && !body.requisitionId) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Either quotationId or requisitionId must be provided to create a Purchase Order.",
        400
      );
    }

    return await withAuthorizedTenant(req, "po:manage", async ({ user, tx }) => {
      let targetRequisitionId: string;
      let targetRfqId: string | null = null;
      let targetQuotationId: string | null = null;
      let targetSupplierId: string;
      let targetWarehouseId: string;
      let currency = "INR";
      let paymentTerms = body.paymentTerms ?? "Net 30";
      let deliveryTerms = body.deliveryTerms;
      let expectedDeliveryDate = body.expectedDeliveryDate;
      let freightDec = dec(body.freightAmount);
      let additionalDec = dec(body.additionalCharges);
      let subtotalDec = dec(0);
      let taxDec = dec(0);

      const resolvedItems: Array<{
        lineNumber: number;
        productId: string;
        quantityOrdered: string;
        unit: string;
        unitPrice: string;
        taxRate: string;
        taxAmount: string;
        lineTotal: string;
      }> = [];

      if (body.quotationId) {
        const [quote] = await tx
          .select()
          .from(quotations)
          .where(
            and(eq(quotations.id, body.quotationId), eq(quotations.tenantId, user.tenantId))
          );

        if (!quote) {
          throw new AppError(ERROR_CODES.NOT_FOUND, "Quotation not found.", 404);
        }

        if (quote.status !== "AWARDED") {
          throw new AppError(
            ERROR_CODES.INVALID_STATE_TRANSITION,
            "Quotation must be AWARDED before creating a Purchase Order directly.",
            400
          );
        }

        const [rfq] = await tx
          .select()
          .from(rfqs)
          .where(and(eq(rfqs.id, quote.rfqId), eq(rfqs.tenantId, user.tenantId)));

        if (!rfq) {
          throw new AppError(ERROR_CODES.NOT_FOUND, "Linked RFQ not found.", 404);
        }

        const [requisition] = await tx
          .select()
          .from(requisitions)
          .where(
            and(eq(requisitions.id, rfq.requisitionId), eq(requisitions.tenantId, user.tenantId))
          );

        if (!requisition) {
          throw new AppError(ERROR_CODES.NOT_FOUND, "Linked requisition not found.", 404);
        }

        targetRequisitionId = requisition.id;
        targetRfqId = rfq.id;
        targetQuotationId = quote.id;
        targetSupplierId = quote.supplierId;
        targetWarehouseId = body.warehouseId ?? requisition.warehouseId;
        currency = quote.currency;
        paymentTerms = body.paymentTerms ?? quote.paymentTerms;
        if (!expectedDeliveryDate) {
          const leadDays = Math.max(0, quote.deliveryLeadDays);
          expectedDeliveryDate = new Date(Date.now() + leadDays * 86_400_000)
            .toISOString()
            .slice(0, 10);
        }

        if (body.freightAmount === 0 && dec(quote.freightAmount).gt(0)) {
          freightDec = dec(quote.freightAmount);
        }
        if (body.additionalCharges === 0 && dec(quote.additionalCharges).gt(0)) {
          additionalDec = dec(quote.additionalCharges);
        }

        const qItems = await tx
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
              eq(quotationItems.quotationId, quote.id),
              eq(quotationItems.tenantId, user.tenantId)
            )
          )
          .orderBy(asc(requisitionItems.lineNumber));

        qItems.forEach((row, idx) => {
          const lineSub = dec(row.item.quantity).times(dec(row.item.unitPrice));
          subtotalDec = subtotalDec.plus(lineSub);
          taxDec = taxDec.plus(dec(row.item.taxAmount));
          resolvedItems.push({
            lineNumber: row.reqLineNumber ?? idx + 1,
            productId: row.item.productId,
            quantityOrdered: money(row.item.quantity),
            unit: row.reqUnit || row.productUom || "UNIT",
            unitPrice: money(row.item.unitPrice),
            taxRate: money(row.item.taxRate),
            taxAmount: money(row.item.taxAmount),
            lineTotal: money(row.item.lineTotal),
          });
        });

        if (subtotalDec.isZero() && dec(quote.subtotalAmount).gt(0)) {
          subtotalDec = dec(quote.subtotalAmount);
          taxDec = dec(quote.taxAmount);
        }
      } else {
        // Direct PO from approved requisition
        if (!body.supplierId) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            "supplierId is required when creating a Purchase Order from a Requisition.",
            400
          );
        }

        const [requisition] = await tx
          .select()
          .from(requisitions)
          .where(
            and(
              eq(requisitions.id, body.requisitionId!),
              eq(requisitions.tenantId, user.tenantId)
            )
          );

        if (!requisition) {
          throw new AppError(ERROR_CODES.NOT_FOUND, "Requisition not found.", 404);
        }

        if (
          requisition.status !== "APPROVED" &&
          requisition.status !== "RFQ_CREATED" &&
          requisition.status !== "PO_ISSUED"
        ) {
          throw new AppError(
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Requisition '${requisition.prNumber}' in status '${requisition.status}' cannot be converted to a Purchase Order.`,
            400
          );
        }

        const [supplier] = await tx
          .select()
          .from(suppliers)
          .where(
            and(eq(suppliers.id, body.supplierId), eq(suppliers.tenantId, user.tenantId))
          );

        if (!supplier) {
          throw new AppError(ERROR_CODES.NOT_FOUND, "Supplier not found.", 404);
        }

        if (
          supplier.verificationStatus === "SUSPENDED" ||
          supplier.verificationStatus === "REJECTED"
        ) {
          throw new AppError(
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Supplier '${supplier.legalName}' is '${supplier.verificationStatus}' and cannot receive POs.`,
            400
          );
        }

        targetRequisitionId = requisition.id;
        targetSupplierId = supplier.id;
        targetWarehouseId = body.warehouseId ?? requisition.warehouseId;
        currency = requisition.currency;
        paymentTerms = body.paymentTerms ?? `Net ${supplier.paymentTermsDays}`;
        expectedDeliveryDate = expectedDeliveryDate ?? requisition.requiredDeliveryDate;

        if (body.items && body.items.length > 0) {
          const productIds = Array.from(new Set(body.items.map((i) => i.productId)));
          const prodRows = await tx
            .select()
            .from(products)
            .where(and(eq(products.tenantId, user.tenantId), inArray(products.id, productIds)));
          const prodMap = new Map(prodRows.map((p) => [p.id, p]));

          body.items.forEach((item, idx) => {
            const product = prodMap.get(item.productId);
            if (!product) {
              throw new AppError(
                ERROR_CODES.NOT_FOUND,
                `Product '${item.productId}' not found in this organization.`,
                404
              );
            }
            const taxRate = item.taxRate ?? dec(product.defaultTaxRate).toNumber();
            const calc = calcLineTax(item.quantityOrdered, item.unitPrice, taxRate);
            subtotalDec = subtotalDec.plus(dec(calc.subtotal));
            taxDec = taxDec.plus(dec(calc.taxAmount));
            resolvedItems.push({
              lineNumber: idx + 1,
              productId: product.id,
              quantityOrdered: money(item.quantityOrdered),
              unit: item.unit ?? product.unitOfMeasure,
              unitPrice: money(item.unitPrice),
              taxRate: money(taxRate),
              taxAmount: calc.taxAmount,
              lineTotal: calc.lineTotal,
            });
          });
        } else {
          const reqItems = await tx
            .select({
              item: requisitionItems,
              product: products,
            })
            .from(requisitionItems)
            .innerJoin(products, eq(requisitionItems.productId, products.id))
            .where(
              and(
                eq(requisitionItems.requisitionId, requisition.id),
                eq(requisitionItems.tenantId, user.tenantId)
              )
            )
            .orderBy(asc(requisitionItems.lineNumber));

          if (reqItems.length === 0) {
            throw new AppError(
              ERROR_CODES.VALIDATION_ERROR,
              "Requisition has no line items to convert into a Purchase Order.",
              400
            );
          }

          reqItems.forEach((row) => {
            const calc = calcLineTax(
              row.item.quantity,
              row.item.estimatedUnitPrice,
              row.product.defaultTaxRate
            );
            subtotalDec = subtotalDec.plus(dec(calc.subtotal));
            taxDec = taxDec.plus(dec(calc.taxAmount));
            resolvedItems.push({
              lineNumber: row.item.lineNumber,
              productId: row.item.productId,
              quantityOrdered: money(row.item.quantity),
              unit: row.item.unit,
              unitPrice: money(row.item.estimatedUnitPrice),
              taxRate: money(row.product.defaultTaxRate),
              taxAmount: calc.taxAmount,
              lineTotal: calc.lineTotal,
            });
          });
        }
      }

      // Verify warehouse belongs to tenant
      const [warehouse] = await tx
        .select({ id: warehouses.id })
        .from(warehouses)
        .where(
          and(eq(warehouses.id, targetWarehouseId), eq(warehouses.tenantId, user.tenantId))
        );

      if (!warehouse) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Delivery warehouse not found.", 404);
      }

      const totalAmountDec = subtotalDec.plus(taxDec).plus(freightDec).plus(additionalDec);
      const poNumber = await generateNextDocNumber(
        tx,
        user.tenantId,
        "PO",
        "purchase_orders",
        "po_number"
      );

      const [createdPo] = await tx
        .insert(purchaseOrders)
        .values({
          tenantId: user.tenantId,
          poNumber,
          revisionNumber: 1,
          parentPoId: null,
          requisitionId: targetRequisitionId,
          rfqId: targetRfqId,
          quotationId: targetQuotationId,
          supplierId: targetSupplierId,
          warehouseId: targetWarehouseId,
          currency,
          subtotalAmount: subtotalDec.toFixed(4),
          taxAmount: taxDec.toFixed(4),
          freightAmount: freightDec.toFixed(4),
          additionalCharges: additionalDec.toFixed(4),
          totalAmount: totalAmountDec.toFixed(4),
          deliveryTerms,
          paymentTerms,
          expectedDeliveryDate:
            expectedDeliveryDate ??
            new Date(Date.now() + 14 * 86_400_000).toISOString().slice(0, 10),
          status: body.status,
          createdBy: user.userId,
        })
        .returning();

      const insertedItems =
        resolvedItems.length > 0
          ? await tx
              .insert(poItems)
              .values(
                resolvedItems.map((item) => ({
                  tenantId: user.tenantId,
                  purchaseOrderId: createdPo.id,
                  lineNumber: item.lineNumber,
                  productId: item.productId,
                  quantityOrdered: item.quantityOrdered,
                  quantityReceived: money(0),
                  unit: item.unit,
                  unitPrice: item.unitPrice,
                  taxRate: item.taxRate,
                  taxAmount: item.taxAmount,
                  lineTotal: item.lineTotal,
                }))
              )
              .returning()
          : [];

      const [reqRow] = await tx
        .select({ status: requisitions.status })
        .from(requisitions)
        .where(
          and(eq(requisitions.id, targetRequisitionId), eq(requisitions.tenantId, user.tenantId))
        );

      if (reqRow && reqRow.status !== "PO_ISSUED" && reqRow.status !== "CLOSED") {
        await tx
          .update(requisitions)
          .set({ status: "PO_ISSUED", updatedAt: new Date() })
          .where(
            and(eq(requisitions.id, targetRequisitionId), eq(requisitions.tenantId, user.tenantId))
          );
      }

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
          requisitionId: createdPo.requisitionId,
          quotationId: createdPo.quotationId,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok({ purchaseOrder: createdPo, items: insertedItems }, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
