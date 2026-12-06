import { and, asc, eq, inArray, ne } from "drizzle-orm";
import Decimal from "decimal.js";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { dec, money } from "@/lib/decimal";
import type { AppDatabase } from "@/server/db/client";
import {
  products,
  quotationItems,
  quotations,
  requisitionItems,
  requisitions,
  rfqs,
  suppliers,
} from "@/server/db/schema";
import { AppError } from "@/server/http/response";

export const COMPARISON_WEIGHTS = {
  landedCost: 50,
  deliveryLeadTime: 20,
  supplierPerformance: 20,
  warrantyAndTerms: 10,
} as const;

export interface ComparisonRequisitionItem {
  id: string;
  lineNumber: number;
  productId: string;
  productSku: string;
  productName: string;
  unitOfMeasure: string;
  description: string | null;
  quantity: string;
  unit: string;
  estimatedUnitPrice: string;
  estimatedLineTotal: string;
}

export interface ComparisonQuoteItem {
  id: string;
  requisitionItemId: string;
  productId: string;
  productSku: string;
  productName: string;
  unitOfMeasure: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

export interface ComparisonScoreBreakdown {
  landedCostScore: string;
  deliveryLeadTimeScore: string;
  supplierPerformanceScore: string;
  warrantyAndTermsScore: string;
  weights: typeof COMPARISON_WEIGHTS;
}

export interface RankedQuotationComparison {
  id: string;
  quoteNumber: string;
  rfqId: string;
  supplierId: string;
  status: string;
  currency: string;
  supplier: {
    id: string;
    supplierCode: string;
    legalName: string;
    tradeName: string | null;
    gstin: string | null;
    verificationStatus: string;
    performanceScore: string;
    onTimeDeliveryRate: string;
    qualityRating: string;
    paymentTermsDays: number;
  };
  subtotalAmount: string;
  taxAmount: string;
  freightAmount: string;
  additionalCharges: string;
  totalLandedCost: string;
  deliveryLeadDays: number;
  paymentTerms: string;
  paymentTermsDaysParsed: number;
  warrantyMonths: number;
  validUntil: string;
  notes: string | null;
  submittedAt: string;
  comparisonScore: string;
  rank: number;
  rankByLandedCost: number;
  isLowestLandedCost: boolean;
  isHighestOverallScore: boolean;
  scoreBreakdown: ComparisonScoreBreakdown;
  items: ComparisonQuoteItem[];
}

export interface RecommendationSummary {
  quotationId: string;
  quoteNumber: string;
  supplierId: string;
  supplierName: string;
  totalLandedCost: string;
  comparisonScore: string;
  deliveryLeadDays: number;
}

export interface RfqComparisonResult {
  rfq: {
    id: string;
    rfqNumber: string;
    title: string;
    status: string;
    requisitionId: string;
    prNumber: string;
    departmentId: string;
    warehouseId: string;
    submissionDeadline: string;
    awardedQuotationId: string | null;
  };
  requisitionItems: ComparisonRequisitionItem[];
  quotations: RankedQuotationComparison[];
  recommendedLowestLandedCost: RecommendationSummary | null;
  recommendedHighestOverall: RecommendationSummary | null;
}

function clampScore(value: Decimal): Decimal {
  if (value.lt(0)) return new Decimal(0);
  if (value.gt(100)) return new Decimal(100);
  return value;
}

/**
 * Deterministically parses payment credit days from free-text payment terms
 * (e.g. "Net 45", "NET_30", "60 days", "100% Advance") with supplier fallback.
 */
export function parsePaymentTermsDays(
  paymentTerms: string | null | undefined,
  fallbackDays: number
): number {
  const normalized = (paymentTerms ?? "").trim().toLowerCase();
  if (!normalized) {
    return Math.max(0, Math.min(180, fallbackDays || 0));
  }
  if (
    normalized.includes("advance") ||
    normalized.includes("cod") ||
    normalized.includes("immediate") ||
    normalized.includes("upon delivery")
  ) {
    // Check if there is a split like "50% Advance, 50% Net 30"
    const netMatch = normalized.match(/net[\s_-]*(\d+)/i);
    if (!netMatch) return 0;
    const days = Number.parseInt(netMatch[1], 10);
    return Number.isFinite(days) ? Math.max(0, Math.min(180, Math.round(days / 2))) : 0;
  }
  const match = normalized.match(/(\d+)/);
  if (match) {
    const parsed = Number.parseInt(match[1], 10);
    if (Number.isFinite(parsed)) {
      return Math.max(0, Math.min(180, parsed));
    }
  }
  return Math.max(0, Math.min(180, fallbackDays || 0));
}

/**
 * Deterministic Vendor Comparison Engine:
 * - Recomputes exact totalLandedCost = subtotal + taxAmount + freightAmount + additionalCharges
 * - Computes weighted comparisonScore (0-100):
 *   Landed Cost (50%) + Delivery Lead Time (20%) + Supplier Performance (20%) + Warranty & Payment Terms (10%)
 * - Persists updated totalLandedCost and comparisonScore on quotations
 * - Returns ranked comparison matrix and lowest-cost / highest-score recommendations
 */
export async function compareRfqQuotations(
  tx: AppDatabase,
  tenantId: string,
  rfqId: string
): Promise<RfqComparisonResult> {
  const [rfqRow] = await tx
    .select({
      id: rfqs.id,
      rfqNumber: rfqs.rfqNumber,
      title: rfqs.title,
      status: rfqs.status,
      requisitionId: rfqs.requisitionId,
      submissionDeadline: rfqs.submissionDeadline,
      awardedQuotationId: rfqs.awardedQuotationId,
      prNumber: requisitions.prNumber,
      departmentId: requisitions.departmentId,
      warehouseId: requisitions.warehouseId,
    })
    .from(rfqs)
    .innerJoin(requisitions, eq(rfqs.requisitionId, requisitions.id))
    .where(and(eq(rfqs.id, rfqId), eq(rfqs.tenantId, tenantId)));

  if (!rfqRow) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "RFQ not found in this organization.", 404);
  }

  const reqItemRows = await tx
    .select({
      id: requisitionItems.id,
      lineNumber: requisitionItems.lineNumber,
      productId: requisitionItems.productId,
      productSku: products.sku,
      productName: products.name,
      unitOfMeasure: products.unitOfMeasure,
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
        eq(requisitionItems.requisitionId, rfqRow.requisitionId),
        eq(requisitionItems.tenantId, tenantId)
      )
    )
    .orderBy(asc(requisitionItems.lineNumber));

  const quoteRows = await tx
    .select({
      quote: quotations,
      supplier: suppliers,
    })
    .from(quotations)
    .innerJoin(suppliers, eq(quotations.supplierId, suppliers.id))
    .where(
      and(
        eq(quotations.rfqId, rfqId),
        eq(quotations.tenantId, tenantId),
        ne(quotations.status, "DRAFT")
      )
    )
    .orderBy(asc(quotations.submittedAt), asc(quotations.quoteNumber));

  if (quoteRows.length === 0) {
    return {
      rfq: {
        id: rfqRow.id,
        rfqNumber: rfqRow.rfqNumber,
        title: rfqRow.title,
        status: rfqRow.status,
        requisitionId: rfqRow.requisitionId,
        prNumber: rfqRow.prNumber,
        departmentId: rfqRow.departmentId,
        warehouseId: rfqRow.warehouseId,
        submissionDeadline: rfqRow.submissionDeadline.toISOString(),
        awardedQuotationId: rfqRow.awardedQuotationId,
      },
      requisitionItems: reqItemRows.map((item) => ({
        ...item,
        quantity: money(item.quantity),
        estimatedUnitPrice: money(item.estimatedUnitPrice),
        estimatedLineTotal: money(item.estimatedLineTotal),
      })),
      quotations: [],
      recommendedLowestLandedCost: null,
      recommendedHighestOverall: null,
    };
  }

  // Fetch all quotation items for these quotations
  const quoteIds = quoteRows.map((r) => r.quote.id);
  const allQuoteItemsRows = await tx
    .select({
      id: quotationItems.id,
      quotationId: quotationItems.quotationId,
      requisitionItemId: quotationItems.requisitionItemId,
      productId: quotationItems.productId,
      productSku: products.sku,
      productName: products.name,
      unitOfMeasure: products.unitOfMeasure,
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
        eq(quotationItems.tenantId, tenantId),
        inArray(quotationItems.quotationId, quoteIds)
      )
    );

  const itemsByQuotation = new Map<string, ComparisonQuoteItem[]>();
  const quoteIdSet = new Set(quoteIds);
  for (const row of allQuoteItemsRows) {
    if (!quoteIdSet.has(row.quotationId)) continue;
    const list = itemsByQuotation.get(row.quotationId) ?? [];
    list.push({
      id: row.id,
      requisitionItemId: row.requisitionItemId,
      productId: row.productId,
      productSku: row.productSku,
      productName: row.productName,
      unitOfMeasure: row.unitOfMeasure,
      quantity: money(row.quantity),
      unitPrice: money(row.unitPrice),
      taxRate: money(row.taxRate),
      taxAmount: money(row.taxAmount),
      lineTotal: money(row.lineTotal),
    });
    itemsByQuotation.set(row.quotationId, list);
  }

  // Step 1: Deterministic landed-cost computation per quotation
  const prepared = quoteRows.map(({ quote, supplier }) => {
    const items = itemsByQuotation.get(quote.id) ?? [];

    let subtotalDec = dec(0);
    let taxDec = dec(0);

    if (items.length > 0) {
      for (const item of items) {
        const lineSub = dec(item.quantity).times(dec(item.unitPrice));
        subtotalDec = subtotalDec.plus(lineSub);
        taxDec = taxDec.plus(dec(item.taxAmount));
      }
    } else {
      subtotalDec = dec(quote.subtotalAmount);
      taxDec = dec(quote.taxAmount);
    }

    if (subtotalDec.isZero() && dec(quote.subtotalAmount).gt(0)) {
      subtotalDec = dec(quote.subtotalAmount);
      taxDec = dec(quote.taxAmount);
    }

    const freightDec = dec(quote.freightAmount);
    const additionalDec = dec(quote.additionalCharges);
    const totalLandedDec = subtotalDec.plus(taxDec).plus(freightDec).plus(additionalDec);

    const paymentTermsDaysParsed = parsePaymentTermsDays(
      quote.paymentTerms,
      supplier.paymentTermsDays
    );

    return {
      quote,
      supplier,
      items,
      subtotalDec,
      taxDec,
      freightDec,
      additionalDec,
      totalLandedDec,
      paymentTermsDaysParsed,
    };
  });

  // Step 2: Benchmark extrema across submitted quotes
  const minLandedCost = prepared.reduce<Decimal>(
    (min, entry) => (entry.totalLandedDec.lt(min) ? entry.totalLandedDec : min),
    prepared[0].totalLandedDec
  );

  const minLeadDays = Math.min(...prepared.map((e) => Math.max(0, e.quote.deliveryLeadDays)));
  const maxWarrantyMonths = Math.max(...prepared.map((e) => Math.max(0, e.quote.warrantyMonths)));
  const maxPaymentDays = Math.max(...prepared.map((e) => Math.max(0, e.paymentTermsDaysParsed)));

  // Step 3: Score each quotation deterministically
  const scored = prepared.map((entry) => {
    // 3a. Landed Cost Competitiveness (50%)
    let landedCostScoreDec: Decimal;
    if (entry.totalLandedDec.lte(0)) {
      landedCostScoreDec = new Decimal(100);
    } else if (minLandedCost.lte(0)) {
      landedCostScoreDec = new Decimal(0);
    } else {
      landedCostScoreDec = clampScore(
        minLandedCost.dividedBy(entry.totalLandedDec).times(100)
      );
    }

    // 3b. Delivery Lead Time (20%)
    const currentLead = Math.max(0, entry.quote.deliveryLeadDays);
    let leadTimeScoreDec: Decimal;
    if (minLeadDays === 0) {
      // Shift by +1 day when fastest quote is same-day (0 days) to prevent division by zero
      leadTimeScoreDec = clampScore(
        new Decimal(1).dividedBy(new Decimal(currentLead + 1)).times(100)
      );
    } else {
      leadTimeScoreDec = clampScore(
        new Decimal(minLeadDays).dividedBy(new Decimal(currentLead)).times(100)
      );
    }

    // 3c. Historical Supplier Performance (20%)
    const perfScoreDec = clampScore(dec(entry.supplier.performanceScore));

    // 3d. Warranty & Payment Terms (10% = 5% warranty + 5% payment terms)
    const warrantyMonths = Math.max(0, entry.quote.warrantyMonths);
    const warrantySubScore =
      maxWarrantyMonths > 0
        ? clampScore(new Decimal(warrantyMonths).dividedBy(maxWarrantyMonths).times(100))
        : new Decimal(0);

    const paymentSubScore =
      maxPaymentDays > 0
        ? clampScore(
            new Decimal(entry.paymentTermsDaysParsed).dividedBy(maxPaymentDays).times(100)
          )
        : new Decimal(0);

    const warrantyAndTermsScoreDec = warrantySubScore.plus(paymentSubScore).dividedBy(2);

    const compositeScoreDec = clampScore(
      landedCostScoreDec
        .times(COMPARISON_WEIGHTS.landedCost)
        .plus(leadTimeScoreDec.times(COMPARISON_WEIGHTS.deliveryLeadTime))
        .plus(perfScoreDec.times(COMPARISON_WEIGHTS.supplierPerformance))
        .plus(warrantyAndTermsScoreDec.times(COMPARISON_WEIGHTS.warrantyAndTerms))
        .dividedBy(100)
    );

    return {
      ...entry,
      landedCostScore: compositeFixed4(landedCostScoreDec),
      deliveryLeadTimeScore: compositeFixed4(leadTimeScoreDec),
      supplierPerformanceScore: compositeFixed4(perfScoreDec),
      warrantyAndTermsScore: compositeFixed4(warrantyAndTermsScoreDec),
      compositeScoreDec,
      comparisonScore: compositeFixed4(compositeScoreDec),
    };
  });

  // Step 4: Persist computed totalLandedCost and comparisonScore on quotations
  for (const entry of scored) {
    const computedSubtotal = entry.subtotalDec.toFixed(4);
    const computedTax = entry.taxDec.toFixed(4);
    const computedTotal = entry.totalLandedDec.toFixed(4);
    await tx
      .update(quotations)
      .set({
        subtotalAmount: computedSubtotal,
        taxAmount: computedTax,
        totalLandedCost: computedTotal,
        comparisonScore: entry.comparisonScore,
      })
      .where(and(eq(quotations.id, entry.quote.id), eq(quotations.tenantId, tenantId)));
  }

  // Step 5: Compute landed-cost ranks
  const sortedByCost = [...scored].sort((a, b) => {
    const costCmp = a.totalLandedDec.comparedTo(b.totalLandedDec);
    if (costCmp !== 0) return costCmp;
    const leadCmp = a.quote.deliveryLeadDays - b.quote.deliveryLeadDays;
    if (leadCmp !== 0) return leadCmp;
    return a.quote.quoteNumber.localeCompare(b.quote.quoteNumber);
  });
  const costRankById = new Map<string, number>();
  sortedByCost.forEach((entry, idx) => costRankById.set(entry.quote.id, idx + 1));
  const lowestCostId = sortedByCost[0]?.quote.id ?? null;

  // Step 6: Sort by composite comparisonScore descending (tie-breakers: lowest landed cost, fastest lead time, quoteNumber)
  const sortedByScore = [...scored].sort((a, b) => {
    const scoreCmp = b.compositeScoreDec.comparedTo(a.compositeScoreDec);
    if (scoreCmp !== 0) return scoreCmp;
    const costCmp = a.totalLandedDec.comparedTo(b.totalLandedDec);
    if (costCmp !== 0) return costCmp;
    const leadCmp = a.quote.deliveryLeadDays - b.quote.deliveryLeadDays;
    if (leadCmp !== 0) return leadCmp;
    return a.quote.quoteNumber.localeCompare(b.quote.quoteNumber);
  });
  const highestScoreId = sortedByScore[0]?.quote.id ?? null;

  const rankedQuotations: RankedQuotationComparison[] = sortedByScore.map((entry, idx) => ({
    id: entry.quote.id,
    quoteNumber: entry.quote.quoteNumber,
    rfqId: entry.quote.rfqId,
    supplierId: entry.quote.supplierId,
    status: entry.quote.status,
    currency: entry.quote.currency,
    supplier: {
      id: entry.supplier.id,
      supplierCode: entry.supplier.supplierCode,
      legalName: entry.supplier.legalName,
      tradeName: entry.supplier.tradeName,
      gstin: entry.supplier.gstin,
      verificationStatus: entry.supplier.verificationStatus,
      performanceScore: money(entry.supplier.performanceScore),
      onTimeDeliveryRate: money(entry.supplier.onTimeDeliveryRate),
      qualityRating: money(entry.supplier.qualityRating),
      paymentTermsDays: entry.supplier.paymentTermsDays,
    },
    subtotalAmount: entry.subtotalDec.toFixed(4),
    taxAmount: entry.taxDec.toFixed(4),
    freightAmount: entry.freightDec.toFixed(4),
    additionalCharges: entry.additionalDec.toFixed(4),
    totalLandedCost: entry.totalLandedDec.toFixed(4),
    deliveryLeadDays: entry.quote.deliveryLeadDays,
    paymentTerms: entry.quote.paymentTerms,
    paymentTermsDaysParsed: entry.paymentTermsDaysParsed,
    warrantyMonths: entry.quote.warrantyMonths,
    validUntil: entry.quote.validUntil,
    notes: entry.quote.notes,
    submittedAt: entry.quote.submittedAt.toISOString(),
    comparisonScore: entry.comparisonScore,
    rank: idx + 1,
    rankByLandedCost: costRankById.get(entry.quote.id) ?? idx + 1,
    isLowestLandedCost: entry.quote.id === lowestCostId,
    isHighestOverallScore: entry.quote.id === highestScoreId,
    scoreBreakdown: {
      landedCostScore: entry.landedCostScore,
      deliveryLeadTimeScore: entry.deliveryLeadTimeScore,
      supplierPerformanceScore: entry.supplierPerformanceScore,
      warrantyAndTermsScore: entry.warrantyAndTermsScore,
      weights: COMPARISON_WEIGHTS,
    },
    items: entry.items,
  }));

  const lowestCostEntry = sortedByCost[0] ?? null;
  const highestScoreEntry = sortedByScore[0] ?? null;

  return {
    rfq: {
      id: rfqRow.id,
      rfqNumber: rfqRow.rfqNumber,
      title: rfqRow.title,
      status: rfqRow.status,
      requisitionId: rfqRow.requisitionId,
      prNumber: rfqRow.prNumber,
      departmentId: rfqRow.departmentId,
      warehouseId: rfqRow.warehouseId,
      submissionDeadline: rfqRow.submissionDeadline.toISOString(),
      awardedQuotationId: rfqRow.awardedQuotationId,
    },
    requisitionItems: reqItemRows.map((item) => ({
      ...item,
      quantity: money(item.quantity),
      estimatedUnitPrice: money(item.estimatedUnitPrice),
      estimatedLineTotal: money(item.estimatedLineTotal),
    })),
    quotations: rankedQuotations,
    recommendedLowestLandedCost: lowestCostEntry
      ? {
          quotationId: lowestCostEntry.quote.id,
          quoteNumber: lowestCostEntry.quote.quoteNumber,
          supplierId: lowestCostEntry.supplier.id,
          supplierName: lowestCostEntry.supplier.legalName,
          totalLandedCost: lowestCostEntry.totalLandedDec.toFixed(4),
          comparisonScore: lowestCostEntry.comparisonScore,
          deliveryLeadDays: lowestCostEntry.quote.deliveryLeadDays,
        }
      : null,
    recommendedHighestOverall: highestScoreEntry
      ? {
          quotationId: highestScoreEntry.quote.id,
          quoteNumber: highestScoreEntry.quote.quoteNumber,
          supplierId: highestScoreEntry.supplier.id,
          supplierName: highestScoreEntry.supplier.legalName,
          totalLandedCost: highestScoreEntry.totalLandedDec.toFixed(4),
          comparisonScore: highestScoreEntry.comparisonScore,
          deliveryLeadDays: highestScoreEntry.quote.deliveryLeadDays,
        }
      : null,
  };
}

function compositeFixed4(value: Decimal): string {
  return value.toFixed(4);
}
