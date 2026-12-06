import { and, asc, eq, inArray } from "drizzle-orm";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { dec, money, qty } from "@/lib/decimal";
import type { AppDatabase } from "@/server/db/client";
import {
  goodsReceiptItems,
  goodsReceipts,
  invoiceItems,
  invoiceMatches,
  invoices,
  poItems,
  products,
  purchaseOrders,
  suppliers,
} from "@/server/db/schema";
import { AppError } from "@/server/http/response";

export interface ThreeWayDiscrepancy {
  type:
    | "MISSING_POSTED_GRN"
    | "UNMATCHED_INVOICE_ITEM"
    | "QUANTITY_VARIANCE"
    | "PRICE_VARIANCE"
    | "TAX_VARIANCE"
    | "HEADER_TOTAL_MISMATCH"
    | "GSTIN_MISMATCH"
    | "CURRENCY_MISMATCH";
  severity: "HIGH" | "MEDIUM";
  invoiceItemId?: string;
  poItemId?: string;
  productId?: string;
  description: string;
  expected: string;
  actual: string;
  variance: string;
  message: string;
}

export interface ThreeWayLineComparison {
  invoiceItemId: string;
  poItemId: string | null;
  productId: string | null;
  productSku: string | null;
  description: string;
  poOrderedQty: string;
  totalAcceptedGrnQty: string;
  invoiceBilledQty: string;
  quantityVariance: string;
  poUnitPrice: string;
  invoiceUnitPrice: string;
  priceVariance: string;
  poTaxRate: string;
  invoiceTaxRate: string;
  expectedTaxAmount: string;
  invoiceTaxAmount: string;
  taxVariance: string;
  hasDiscrepancy: boolean;
}

export interface ThreeWayMatchResult {
  invoice: typeof invoices.$inferSelect;
  match: typeof invoiceMatches.$inferSelect;
  lineComparisons: ThreeWayLineComparison[];
  discrepancies: ThreeWayDiscrepancy[];
  postedGrnNumbers: string[];
}

const DISALLOWED_PO_STATUSES = new Set(["DRAFT", "PENDING_APPROVAL", "CANCELLED"]);
const FINALIZED_INVOICE_STATUSES = new Set(["FINANCE_APPROVED", "HANDED_OFF", "REJECTED"]);

/**
 * Deterministic Three-Way Matching Engine (PO vs Posted GRNs vs Invoice).
 * Flags any quantity over-billing, missing posted GRN, unit price drift, tax variance (> 0.05),
 * header total mismatch, or GSTIN mismatch, and persists an immutable invoice_matches snapshot.
 */
export async function performThreeWayMatch(
  tx: AppDatabase,
  tenantId: string,
  invoiceId: string
): Promise<ThreeWayMatchResult> {
  const [invoice] = await tx
    .select()
    .from(invoices)
    .where(and(eq(invoices.id, invoiceId), eq(invoices.tenantId, tenantId)));

  if (!invoice) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Invoice not found.", 404);
  }

  if (FINALIZED_INVOICE_STATUSES.has(invoice.status)) {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Invoice '${invoice.internalInvoiceNumber}' in status '${invoice.status}' cannot be re-matched.`,
      400
    );
  }

  const [po] = await tx
    .select()
    .from(purchaseOrders)
    .where(
      and(eq(purchaseOrders.id, invoice.purchaseOrderId), eq(purchaseOrders.tenantId, tenantId))
    );

  if (!po) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Linked Purchase Order not found.", 404);
  }

  if (DISALLOWED_PO_STATUSES.has(po.status)) {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Purchase Order '${po.poNumber}' in status '${po.status}' is not eligible for 3-way matching.`,
      400
    );
  }

  const [supplier] = await tx
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.id, po.supplierId), eq(suppliers.tenantId, tenantId)));

  const invItems = await tx
    .select()
    .from(invoiceItems)
    .where(and(eq(invoiceItems.invoiceId, invoice.id), eq(invoiceItems.tenantId, tenantId)));

  if (invItems.length === 0) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Invoice has no line items to perform 3-way matching.",
      400
    );
  }

  const poItemRows = await tx
    .select({
      poItem: poItems,
      productSku: products.sku,
      productName: products.name,
    })
    .from(poItems)
    .leftJoin(products, eq(poItems.productId, products.id))
    .where(and(eq(poItems.purchaseOrderId, po.id), eq(poItems.tenantId, tenantId)))
    .orderBy(asc(poItems.lineNumber));

  const poItemById = new Map(poItemRows.map((r) => [r.poItem.id, r]));
  const poItemByProductId = new Map<string, (typeof poItemRows)[number]>();
  for (const r of poItemRows) {
    if (!poItemByProductId.has(r.poItem.productId)) {
      poItemByProductId.set(r.poItem.productId, r);
    }
  }

  // Load all POSTED GRNs for this PO
  const postedGrns = await tx
    .select()
    .from(goodsReceipts)
    .where(
      and(
        eq(goodsReceipts.tenantId, tenantId),
        eq(goodsReceipts.purchaseOrderId, po.id),
        eq(goodsReceipts.status, "POSTED")
      )
    );

  const postedGrnIds = postedGrns.map((g) => g.id);
  const postedGrnNumbers = postedGrns.map((g) => g.grnNumber);

  const grnItemRows =
    postedGrnIds.length > 0
      ? await tx
          .select()
          .from(goodsReceiptItems)
          .where(
            and(
              eq(goodsReceiptItems.tenantId, tenantId),
              inArray(goodsReceiptItems.goodsReceiptId, postedGrnIds)
            )
          )
      : [];

  // Sum quantityAccepted across all POSTED GRNs per poItemId
  const acceptedQtyByPoItemId = new Map<string, ReturnType<typeof dec>>();
  for (const grnItem of grnItemRows) {
    const current = acceptedQtyByPoItemId.get(grnItem.poItemId) ?? dec(0);
    acceptedQtyByPoItemId.set(grnItem.poItemId, current.plus(dec(grnItem.quantityAccepted)));
  }

  const discrepancies: ThreeWayDiscrepancy[] = [];
  const lineComparisons: ThreeWayLineComparison[] = [];

  let totalQuantityVarianceDec = dec(0);
  let totalPriceVarianceDec = dec(0);
  let totalTaxVarianceDec = dec(0);
  let sumOfInvoiceLineTotalsDec = dec(0);

  // Track cumulative billed quantity if multiple invoice lines map to the same PO item
  const cumulativeBilledByPoItemId = new Map<string, ReturnType<typeof dec>>();

  if (postedGrns.length === 0) {
    const hasBilledQty = invItems.some((item) => dec(item.quantity).gt(0));
    if (hasBilledQty) {
      discrepancies.push({
        type: "MISSING_POSTED_GRN",
        severity: "HIGH",
        description: `Purchase Order ${po.poNumber}`,
        expected: "At least 1 POSTED Goods Receipt Note (GRN)",
        actual: "0 POSTED GRNs",
        variance: "0.0000",
        message: `No POSTED Goods Receipt Notes found for PO ${po.poNumber}. Goods must be received and posted before invoice matching.`,
      });
    }
  }

  for (const invItem of invItems) {
    sumOfInvoiceLineTotalsDec = sumOfInvoiceLineTotalsDec.plus(dec(invItem.lineTotal));

    const matchedPoRow =
      (invItem.poItemId ? poItemById.get(invItem.poItemId) : undefined) ??
      (invItem.productId ? poItemByProductId.get(invItem.productId) : undefined);

    const invQtyDec = dec(invItem.quantity);
    const invPriceDec = dec(invItem.unitPrice);
    const invTaxDec = dec(invItem.taxAmount);

    if (!matchedPoRow) {
      totalQuantityVarianceDec = totalQuantityVarianceDec.plus(invQtyDec);
      discrepancies.push({
        type: "UNMATCHED_INVOICE_ITEM",
        severity: "HIGH",
        invoiceItemId: invItem.id,
        productId: invItem.productId ?? undefined,
        description: invItem.description,
        expected: "Matching Purchase Order line item",
        actual: `Unlinked item (${qty(invQtyDec)} units @ ${money(invPriceDec)})`,
        variance: qty(invQtyDec),
        message: `Invoice line '${invItem.description}' could not be matched to any line item on PO ${po.poNumber}.`,
      });

      lineComparisons.push({
        invoiceItemId: invItem.id,
        poItemId: invItem.poItemId ?? null,
        productId: invItem.productId ?? null,
        productSku: null,
        description: invItem.description,
        poOrderedQty: "0.0000",
        totalAcceptedGrnQty: "0.0000",
        invoiceBilledQty: qty(invQtyDec),
        quantityVariance: qty(invQtyDec),
        poUnitPrice: "0.0000",
        invoiceUnitPrice: money(invPriceDec),
        priceVariance: money(invPriceDec),
        poTaxRate: "0.0000",
        invoiceTaxRate: money(invItem.taxRate),
        expectedTaxAmount: "0.0000",
        invoiceTaxAmount: money(invTaxDec),
        taxVariance: money(invTaxDec),
        hasDiscrepancy: true,
      });
      continue;
    }

    const poItem = matchedPoRow.poItem;
    const totalAcceptedGrnQtyDec = acceptedQtyByPoItemId.get(poItem.id) ?? dec(0);
    const quantityVarianceDec = invQtyDec.minus(totalAcceptedGrnQtyDec);

    const poUnitPriceDec = dec(poItem.unitPrice);
    const priceVarianceDec = invPriceDec.minus(poUnitPriceDec);
    const extendedPriceVarianceDec = priceVarianceDec.times(invQtyDec);

    const expectedTaxDec = invQtyDec
      .times(invPriceDec)
      .times(dec(poItem.taxRate))
      .dividedBy(100);
    const taxVarianceDec = invTaxDec.minus(expectedTaxDec);

    totalQuantityVarianceDec = totalQuantityVarianceDec.plus(quantityVarianceDec);
    totalPriceVarianceDec = totalPriceVarianceDec.plus(extendedPriceVarianceDec);
    totalTaxVarianceDec = totalTaxVarianceDec.plus(taxVarianceDec);

    const prevBilled = cumulativeBilledByPoItemId.get(poItem.id) ?? dec(0);
    cumulativeBilledByPoItemId.set(poItem.id, prevBilled.plus(invQtyDec));

    let lineHasDiscrepancy = false;

    if (quantityVarianceDec.gt(0)) {
      lineHasDiscrepancy = true;
      discrepancies.push({
        type: "QUANTITY_VARIANCE",
        severity: "HIGH",
        invoiceItemId: invItem.id,
        poItemId: poItem.id,
        productId: poItem.productId,
        description: invItem.description,
        expected: `${qty(totalAcceptedGrnQtyDec)} accepted`,
        actual: `${qty(invQtyDec)} billed`,
        variance: qty(quantityVarianceDec),
        message: `Billed quantity (${qty(invQtyDec)}) exceeds POSTED GRN accepted quantity (${qty(totalAcceptedGrnQtyDec)}) by ${qty(quantityVarianceDec)} for '${invItem.description}'.`,
      });
    }

    if (priceVarianceDec.abs().gt(0)) {
      lineHasDiscrepancy = true;
      discrepancies.push({
        type: "PRICE_VARIANCE",
        severity: "HIGH",
        invoiceItemId: invItem.id,
        poItemId: poItem.id,
        productId: poItem.productId,
        description: invItem.description,
        expected: money(poUnitPriceDec),
        actual: money(invPriceDec),
        variance: money(priceVarianceDec),
        message: `Unit price variance on '${invItem.description}': PO price ${money(poUnitPriceDec)} vs Invoice price ${money(invPriceDec)} (diff ${money(priceVarianceDec)}/unit).`,
      });
    }

    if (taxVarianceDec.abs().gt(0.05)) {
      lineHasDiscrepancy = true;
      discrepancies.push({
        type: "TAX_VARIANCE",
        severity: "MEDIUM",
        invoiceItemId: invItem.id,
        poItemId: poItem.id,
        productId: poItem.productId,
        description: invItem.description,
        expected: money(expectedTaxDec),
        actual: money(invTaxDec),
        variance: money(taxVarianceDec),
        message: `Tax variance on '${invItem.description}': expected ${money(expectedTaxDec)} (${money(poItem.taxRate)}%) vs billed ${money(invTaxDec)} (diff ${money(taxVarianceDec)}).`,
      });
    }

    lineComparisons.push({
      invoiceItemId: invItem.id,
      poItemId: poItem.id,
      productId: poItem.productId,
      productSku: matchedPoRow.productSku ?? null,
      description: invItem.description,
      poOrderedQty: qty(poItem.quantityOrdered),
      totalAcceptedGrnQty: qty(totalAcceptedGrnQtyDec),
      invoiceBilledQty: qty(invQtyDec),
      quantityVariance: qty(quantityVarianceDec),
      poUnitPrice: money(poUnitPriceDec),
      invoiceUnitPrice: money(invPriceDec),
      priceVariance: money(priceVarianceDec),
      poTaxRate: money(poItem.taxRate),
      invoiceTaxRate: money(invItem.taxRate),
      expectedTaxAmount: money(expectedTaxDec),
      invoiceTaxAmount: money(invTaxDec),
      taxVariance: money(taxVarianceDec),
      hasDiscrepancy: lineHasDiscrepancy,
    });
  }

  // Catch split-line over-billing against the same PO item
  for (const [poItemId, billedSum] of cumulativeBilledByPoItemId.entries()) {
    const accepted = acceptedQtyByPoItemId.get(poItemId) ?? dec(0);
    const matchingLines = invItems.filter((i) => i.poItemId === poItemId);
    if (matchingLines.length > 1 && billedSum.gt(accepted)) {
      const poRow = poItemById.get(poItemId);
      const diff = billedSum.minus(accepted);
      discrepancies.push({
        type: "QUANTITY_VARIANCE",
        severity: "HIGH",
        poItemId,
        productId: poRow?.poItem.productId,
        description: poRow?.productName ?? "Aggregated PO Line",
        expected: `${qty(accepted)} accepted`,
        actual: `${qty(billedSum)} total billed across ${matchingLines.length} lines`,
        variance: qty(diff),
        message: `Combined invoice lines for PO item exceed POSTED GRN accepted quantity (${qty(accepted)}) by ${qty(diff)}.`,
      });
    }
  }

  // Header total vs sum of line totals check
  const headerTotalDec = dec(invoice.totalAmount);
  const headerTotalDiffDec = headerTotalDec.minus(sumOfInvoiceLineTotalsDec);
  if (headerTotalDiffDec.abs().gt(0.05)) {
    discrepancies.push({
      type: "HEADER_TOTAL_MISMATCH",
      severity: "HIGH",
      description: `Invoice ${invoice.supplierInvoiceNumber} Header Total`,
      expected: money(sumOfInvoiceLineTotalsDec),
      actual: money(headerTotalDec),
      variance: money(headerTotalDiffDec),
      message: `Invoice header total (${money(headerTotalDec)}) does not match sum of invoice line totals (${money(sumOfInvoiceLineTotalsDec)}).`,
    });
  }

  // GSTIN consistency check
  const invGstin = invoice.supplierGstin?.trim().toUpperCase() || null;
  const supGstin = supplier?.gstin?.trim().toUpperCase() || null;
  if (invGstin && supGstin && invGstin !== supGstin) {
    discrepancies.push({
      type: "GSTIN_MISMATCH",
      severity: "HIGH",
      description: `Supplier GSTIN (${supplier?.legalName ?? po.supplierId})`,
      expected: supGstin,
      actual: invGstin,
      variance: "MISMATCH",
      message: `Invoice GSTIN '${invGstin}' does not match supplier master GSTIN '${supGstin}'.`,
    });
  }

  // Currency consistency check
  if (
    invoice.currency &&
    po.currency &&
    invoice.currency.trim().toUpperCase() !== po.currency.trim().toUpperCase()
  ) {
    discrepancies.push({
      type: "CURRENCY_MISMATCH",
      severity: "HIGH",
      description: `Invoice Currency`,
      expected: po.currency,
      actual: invoice.currency,
      variance: "MISMATCH",
      message: `Invoice currency '${invoice.currency}' does not match PO currency '${po.currency}'.`,
    });
  }

  const matchStatus = discrepancies.length === 0 ? "MATCHED" : "DISCREPANCY_FLAGGED";

  const [insertedMatch] = await tx
    .insert(invoiceMatches)
    .values({
      tenantId,
      invoiceId: invoice.id,
      purchaseOrderId: po.id,
      grnIds: postedGrnIds,
      matchStatus,
      quantityVariance: qty(totalQuantityVarianceDec),
      priceVariance: money(totalPriceVarianceDec),
      taxVariance: money(totalTaxVarianceDec),
      discrepancies: discrepancies as unknown as Array<Record<string, unknown>>,
    })
    .returning();

  const [updatedInvoice] = await tx
    .update(invoices)
    .set({
      status: matchStatus,
      updatedAt: new Date(),
    })
    .where(and(eq(invoices.id, invoice.id), eq(invoices.tenantId, tenantId)))
    .returning();

  return {
    invoice: updatedInvoice,
    match: insertedMatch,
    lineComparisons,
    discrepancies,
    postedGrnNumbers,
  };
}
