import { and, asc, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { calcLineTax, dec, money } from "@/lib/decimal";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { poItems, products, purchaseOrders } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const revisePoItemSchema = z.object({
  productId: z.string().uuid(),
  quantityOrdered: z.coerce.number().positive(),
  unit: z.string().trim().min(1).max(30).optional(),
  unitPrice: z.coerce.number().nonnegative(),
  taxRate: z.coerce.number().min(0).max(100).optional(),
});

const revisePoSchema = z.object({
  deliveryTerms: z.string().trim().min(2).max(500).optional(),
  paymentTerms: z.string().trim().min(2).max(200).optional(),
  expectedDeliveryDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "expectedDeliveryDate must be YYYY-MM-DD.")
    .optional(),
  freightAmount: z.coerce.number().min(0).optional(),
  additionalCharges: z.coerce.number().min(0).optional(),
  items: z.array(revisePoItemSchema).min(1).optional(),
  reason: z.string().trim().max(500).optional(),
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
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid Purchase Order ID.", 400);
    }

    const body = await parseJsonBody(req, revisePoSchema);

    return await withAuthorizedTenant(req, "po:manage", async ({ user, tx }) => {
      const [existingPo] = await tx
        .select()
        .from(purchaseOrders)
        .where(
          and(eq(purchaseOrders.id, parsedId.data), eq(purchaseOrders.tenantId, user.tenantId))
        );

      if (!existingPo) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase Order not found.", 404);
      }

      if (
        existingPo.status === "CANCELLED" ||
        existingPo.status === "CLOSED" ||
        existingPo.status === "RECEIVED"
      ) {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Purchase Order '${existingPo.poNumber}' in status '${existingPo.status}' cannot be revised.`,
          400
        );
      }

      const [latestRevRow] = await tx
        .select({ revisionNumber: purchaseOrders.revisionNumber })
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.tenantId, user.tenantId),
            eq(purchaseOrders.poNumber, existingPo.poNumber)
          )
        )
        .orderBy(desc(purchaseOrders.revisionNumber))
        .limit(1);

      const nextRevisionNumber =
        Math.max(existingPo.revisionNumber, latestRevRow?.revisionNumber ?? 1) + 1;

      const freightDec =
        body.freightAmount !== undefined
          ? dec(body.freightAmount)
          : dec(existingPo.freightAmount);
      const additionalDec =
        body.additionalCharges !== undefined
          ? dec(body.additionalCharges)
          : dec(existingPo.additionalCharges);

      let subtotalDec = dec(0);
      let taxDec = dec(0);
      const newItemsSpec: Array<{
        lineNumber: number;
        productId: string;
        quantityOrdered: string;
        unit: string;
        unitPrice: string;
        taxRate: string;
        taxAmount: string;
        lineTotal: string;
      }> = [];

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
          newItemsSpec.push({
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
        const priorItems = await tx
          .select()
          .from(poItems)
          .where(
            and(eq(poItems.purchaseOrderId, existingPo.id), eq(poItems.tenantId, user.tenantId))
          )
          .orderBy(asc(poItems.lineNumber));

        priorItems.forEach((item) => {
          const lineSub = dec(item.quantityOrdered).times(dec(item.unitPrice));
          subtotalDec = subtotalDec.plus(lineSub);
          taxDec = taxDec.plus(dec(item.taxAmount));
          newItemsSpec.push({
            lineNumber: item.lineNumber,
            productId: item.productId,
            quantityOrdered: money(item.quantityOrdered),
            unit: item.unit,
            unitPrice: money(item.unitPrice),
            taxRate: money(item.taxRate),
            taxAmount: money(item.taxAmount),
            lineTotal: money(item.lineTotal),
          });
        });

        if (priorItems.length === 0) {
          subtotalDec = dec(existingPo.subtotalAmount);
          taxDec = dec(existingPo.taxAmount);
        }
      }

      const totalAmountDec = subtotalDec.plus(taxDec).plus(freightDec).plus(additionalDec);

      const [revisedPo] = await tx
        .insert(purchaseOrders)
        .values({
          tenantId: user.tenantId,
          poNumber: existingPo.poNumber,
          revisionNumber: nextRevisionNumber,
          parentPoId: existingPo.id,
          requisitionId: existingPo.requisitionId,
          rfqId: existingPo.rfqId,
          quotationId: existingPo.quotationId,
          supplierId: existingPo.supplierId,
          warehouseId: existingPo.warehouseId,
          currency: existingPo.currency,
          subtotalAmount: subtotalDec.toFixed(4),
          taxAmount: taxDec.toFixed(4),
          freightAmount: freightDec.toFixed(4),
          additionalCharges: additionalDec.toFixed(4),
          totalAmount: totalAmountDec.toFixed(4),
          deliveryTerms: body.deliveryTerms ?? existingPo.deliveryTerms,
          paymentTerms: body.paymentTerms ?? existingPo.paymentTerms,
          expectedDeliveryDate: body.expectedDeliveryDate ?? existingPo.expectedDeliveryDate,
          status: "PENDING_APPROVAL",
          createdBy: user.userId,
        })
        .returning();

      const insertedItems =
        newItemsSpec.length > 0
          ? await tx
              .insert(poItems)
              .values(
                newItemsSpec.map((item) => ({
                  tenantId: user.tenantId,
                  purchaseOrderId: revisedPo.id,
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

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "PURCHASE_ORDER_REVISED",
        entityType: "PURCHASE_ORDER",
        entityId: revisedPo.id,
        beforeState: {
          id: existingPo.id,
          poNumber: existingPo.poNumber,
          revisionNumber: existingPo.revisionNumber,
          totalAmount: existingPo.totalAmount,
          deliveryTerms: existingPo.deliveryTerms,
          paymentTerms: existingPo.paymentTerms,
        },
        afterState: {
          id: revisedPo.id,
          poNumber: revisedPo.poNumber,
          revisionNumber: revisedPo.revisionNumber,
          parentPoId: revisedPo.parentPoId,
          totalAmount: revisedPo.totalAmount,
          deliveryTerms: revisedPo.deliveryTerms,
          paymentTerms: revisedPo.paymentTerms,
          reason: body.reason ?? null,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok({ purchaseOrder: revisedPo, items: insertedItems }, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
