import crypto from "node:crypto";
import {
  and,
  asc,
  desc,
  eq,
  ilike,
  isNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import Decimal from "decimal.js";
import { ERROR_CODES, STOCK_MOVEMENT_TYPES, type StockMovementType } from "@/lib/contracts/enums";
import { dec, money, qty } from "@/lib/decimal";
import type { AppDatabase } from "@/server/db/client";
import {
  productCategories,
  products,
  stockMovements,
  users,
  warehouses,
} from "@/server/db/schema";
import { AppError } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const POSITIVE_MOVEMENT_TYPES = new Set<StockMovementType>([
  "GRN_RECEIPT",
  "TRANSFER_IN",
  "ADJUSTMENT_IN",
]);

const NEGATIVE_MOVEMENT_TYPES = new Set<StockMovementType>([
  "TRANSFER_OUT",
  "ADJUSTMENT_OUT",
  "ISSUE",
]);

export interface StockBalanceFilters {
  warehouseId?: string | null;
  productId?: string | null;
  batchNumber?: string | null;
  search?: string | null;
  includeZero?: boolean;
}

export interface StockBalanceRow {
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  productId: string;
  productSku: string;
  productName: string;
  categoryName: string | null;
  unitOfMeasure: string;
  isBatchTracked: boolean;
  batchNumber: string | null;
  quantityOnHand: string;
  unitCost: string;
  totalValuation: string;
  reorderLevel: string;
  lastMovementAt: string;
}

export interface StockBalancesResult {
  items: StockBalanceRow[];
  summary: {
    totalQuantity: string;
    totalValuation: string;
    distinctProducts: number;
    distinctWarehouses: number;
    rowCount: number;
  };
}

export interface ReorderAlertFilters {
  search?: string | null;
  severity?: "OUT_OF_STOCK" | "BELOW_REORDER" | "AT_REORDER" | null;
}

export interface ReorderAlertRow {
  productId: string;
  sku: string;
  name: string;
  categoryName: string | null;
  unitOfMeasure: string;
  isBatchTracked: boolean;
  totalOnHand: string;
  reorderLevel: string;
  reorderQuantity: string;
  shortageQuantity: string;
  suggestedOrderQuantity: string;
  standardUnitCost: string;
  estimatedRestockCost: string;
  severity: "OUT_OF_STOCK" | "BELOW_REORDER" | "AT_REORDER";
}

export interface StockLedgerFilters {
  page: number;
  pageSize: number;
  warehouseId?: string | null;
  productId?: string | null;
  movementType?: StockMovementType | null;
  batchNumber?: string | null;
  search?: string | null;
}

export interface PostStockMovementParams {
  tenantId: string;
  warehouseId: string;
  productId: string;
  movementType: StockMovementType;
  quantityDelta: string | number | Decimal;
  unitCost?: string | number | Decimal | null;
  batchNumber?: string | null;
  referenceType: string;
  referenceId: string;
  reason?: string | null;
  createdBy: string;
}

export interface TransferStockParams {
  tenantId: string;
  sourceWarehouseId: string;
  destinationWarehouseId: string;
  productId: string;
  quantity: string | number | Decimal;
  batchNumber?: string | null;
  reason?: string | null;
  actorUserId: string;
  actorRole: string;
  requestId?: string | null;
  ipAddress?: string | null;
}

export interface AdjustStockParams {
  tenantId: string;
  warehouseId: string;
  productId: string;
  adjustmentType: "ADJUSTMENT_IN" | "ADJUSTMENT_OUT";
  quantity: string | number | Decimal;
  unitCost?: string | number | Decimal | null;
  batchNumber?: string | null;
  reason: string;
  actorUserId: string;
  actorRole: string;
  requestId?: string | null;
  ipAddress?: string | null;
}

function normalizeBatch(batchNumber?: string | null): string | null {
  const trimmed = batchNumber?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function buildBucketWhere(
  tenantId: string,
  warehouseId: string,
  productId: string,
  batchNumber: string | null
): SQL {
  const batchCondition =
    batchNumber === null
      ? isNull(stockMovements.batchNumber)
      : eq(stockMovements.batchNumber, batchNumber);
  return and(
    eq(stockMovements.tenantId, tenantId),
    eq(stockMovements.warehouseId, warehouseId),
    eq(stockMovements.productId, productId),
    batchCondition
  )!;
}

async function lockAndComputeBucketBalance(
  tx: AppDatabase,
  tenantId: string,
  warehouseId: string,
  productId: string,
  batchNumber: string | null
): Promise<{ currentQuantity: Decimal; currentTotalValue: Decimal }> {
  const lockKey = `stock:${tenantId}:${warehouseId}:${productId}:${batchNumber ?? "__NULL__"}`;
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`);

  const whereClause = buildBucketWhere(tenantId, warehouseId, productId, batchNumber);
  const [agg] = await tx
    .select({
      sumQty: sql<string>`COALESCE(SUM(${stockMovements.quantityDelta}), 0)::text`,
      sumValue: sql<string>`COALESCE(SUM(${stockMovements.totalValueDelta}), 0)::text`,
    })
    .from(stockMovements)
    .where(whereClause);

  return {
    currentQuantity: dec(agg?.sumQty ?? "0"),
    currentTotalValue: dec(agg?.sumValue ?? "0"),
  };
}

/**
 * Aggregates the immutable stock_movements ledger by (warehouseId, productId, batchNumber)
 * using SQL SUM + decimal.js without relying on any mutable balance columns.
 */
export async function getStockBalances(
  tx: AppDatabase,
  tenantId: string,
  filters: StockBalanceFilters = {}
): Promise<StockBalancesResult> {
  const conditions: SQL[] = [eq(stockMovements.tenantId, tenantId)];

  if (filters.warehouseId) {
    conditions.push(eq(stockMovements.warehouseId, filters.warehouseId));
  }
  if (filters.productId) {
    conditions.push(eq(stockMovements.productId, filters.productId));
  }
  if (filters.batchNumber) {
    conditions.push(ilike(stockMovements.batchNumber, `%${filters.batchNumber.trim()}%`));
  }
  if (filters.search) {
    const q = `%${filters.search.trim()}%`;
    const searchCond = or(
      ilike(products.sku, q),
      ilike(products.name, q),
      ilike(warehouses.code, q),
      ilike(warehouses.name, q),
      ilike(stockMovements.batchNumber, q)
    );
    if (searchCond) conditions.push(searchCond);
  }

  const groupedRows = await tx
    .select({
      warehouseId: stockMovements.warehouseId,
      warehouseCode: warehouses.code,
      warehouseName: warehouses.name,
      productId: stockMovements.productId,
      productSku: products.sku,
      productName: products.name,
      categoryName: productCategories.name,
      unitOfMeasure: products.unitOfMeasure,
      isBatchTracked: products.isBatchTracked,
      standardUnitCost: products.standardUnitCost,
      reorderLevel: products.reorderLevel,
      batchNumber: stockMovements.batchNumber,
      sumQty: sql<string>`COALESCE(SUM(${stockMovements.quantityDelta}), 0)::text`,
      sumValue: sql<string>`COALESCE(SUM(${stockMovements.totalValueDelta}), 0)::text`,
      lastMovementAt: sql<string>`MAX(${stockMovements.createdAt})::text`,
    })
    .from(stockMovements)
    .innerJoin(warehouses, eq(stockMovements.warehouseId, warehouses.id))
    .innerJoin(products, eq(stockMovements.productId, products.id))
    .leftJoin(productCategories, eq(products.categoryId, productCategories.id))
    .where(and(...conditions))
    .groupBy(
      stockMovements.warehouseId,
      warehouses.code,
      warehouses.name,
      stockMovements.productId,
      products.sku,
      products.name,
      productCategories.name,
      products.unitOfMeasure,
      products.isBatchTracked,
      products.standardUnitCost,
      products.reorderLevel,
      stockMovements.batchNumber
    )
    .orderBy(asc(warehouses.code), asc(products.sku), asc(stockMovements.batchNumber));

  const includeZero = filters.includeZero ?? true;
  const items: StockBalanceRow[] = [];
  let totalQtyAcc = dec(0);
  let totalValAcc = dec(0);
  const productSet = new Set<string>();
  const warehouseSet = new Set<string>();

  for (const row of groupedRows) {
    const qtyDec = dec(row.sumQty);
    if (!includeZero && qtyDec.lte(0)) {
      continue;
    }

    const rawValDec = dec(row.sumValue);
    let valuationDec = dec(0);
    let unitCostDec = dec(row.standardUnitCost);

    if (qtyDec.gt(0)) {
      valuationDec = rawValDec.gt(0) ? rawValDec : qtyDec.times(unitCostDec);
      unitCostDec = valuationDec.dividedBy(qtyDec);
    }

    totalQtyAcc = totalQtyAcc.plus(qtyDec);
    totalValAcc = totalValAcc.plus(valuationDec);
    if (qtyDec.gt(0)) {
      productSet.add(row.productId);
      warehouseSet.add(row.warehouseId);
    }

    items.push({
      warehouseId: row.warehouseId,
      warehouseCode: row.warehouseCode,
      warehouseName: row.warehouseName,
      productId: row.productId,
      productSku: row.productSku,
      productName: row.productName,
      categoryName: row.categoryName ?? null,
      unitOfMeasure: row.unitOfMeasure,
      isBatchTracked: row.isBatchTracked,
      batchNumber: row.batchNumber ?? null,
      quantityOnHand: qty(qtyDec),
      unitCost: money(unitCostDec),
      totalValuation: money(valuationDec),
      reorderLevel: qty(row.reorderLevel),
      lastMovementAt: row.lastMovementAt ? new Date(row.lastMovementAt).toISOString() : "",
    });
  }

  return {
    items,
    summary: {
      totalQuantity: qty(totalQtyAcc),
      totalValuation: money(totalValAcc),
      distinctProducts: productSet.size,
      distinctWarehouses: warehouseSet.size,
      rowCount: items.length,
    },
  };
}

/**
 * Compares total on-hand stock per active product across all warehouses against
 * products.reorderLevel and returns shortage alerts.
 */
export async function getReorderAlerts(
  tx: AppDatabase,
  tenantId: string,
  filters: ReorderAlertFilters = {}
): Promise<ReorderAlertRow[]> {
  const productConditions: SQL[] = [
    eq(products.tenantId, tenantId),
    eq(products.isActive, true),
  ];

  if (filters.search) {
    const q = `%${filters.search.trim()}%`;
    const searchCond = or(ilike(products.sku, q), ilike(products.name, q));
    if (searchCond) productConditions.push(searchCond);
  }

  const productRows = await tx
    .select({
      id: products.id,
      sku: products.sku,
      name: products.name,
      categoryName: productCategories.name,
      unitOfMeasure: products.unitOfMeasure,
      isBatchTracked: products.isBatchTracked,
      standardUnitCost: products.standardUnitCost,
      reorderLevel: products.reorderLevel,
      reorderQuantity: products.reorderQuantity,
    })
    .from(products)
    .leftJoin(productCategories, eq(products.categoryId, productCategories.id))
    .where(and(...productConditions))
    .orderBy(asc(products.sku));

  const stockSums = await tx
    .select({
      productId: stockMovements.productId,
      sumQty: sql<string>`COALESCE(SUM(${stockMovements.quantityDelta}), 0)::text`,
    })
    .from(stockMovements)
    .where(eq(stockMovements.tenantId, tenantId))
    .groupBy(stockMovements.productId);

  const onHandMap = new Map<string, Decimal>();
  for (const s of stockSums) {
    onHandMap.set(s.productId, dec(s.sumQty));
  }

  const alerts: ReorderAlertRow[] = [];

  for (const prod of productRows) {
    const reorderLevelDec = dec(prod.reorderLevel);
    if (reorderLevelDec.lte(0)) {
      continue;
    }

    const totalOnHandDec = onHandMap.get(prod.id) ?? dec(0);
    if (totalOnHandDec.gt(reorderLevelDec)) {
      continue;
    }

    const severity: ReorderAlertRow["severity"] = totalOnHandDec.lte(0)
      ? "OUT_OF_STOCK"
      : totalOnHandDec.lt(reorderLevelDec)
        ? "BELOW_REORDER"
        : "AT_REORDER";

    if (filters.severity && filters.severity !== severity) {
      continue;
    }

    const shortageDec = Decimal.max(dec(0), reorderLevelDec.minus(totalOnHandDec));
    const reorderQtyDec = dec(prod.reorderQuantity);
    const suggestedOrderDec = Decimal.max(reorderQtyDec, shortageDec);
    const unitCostDec = dec(prod.standardUnitCost);
    const estCostDec = suggestedOrderDec.times(unitCostDec);

    alerts.push({
      productId: prod.id,
      sku: prod.sku,
      name: prod.name,
      categoryName: prod.categoryName ?? null,
      unitOfMeasure: prod.unitOfMeasure,
      isBatchTracked: prod.isBatchTracked,
      totalOnHand: qty(totalOnHandDec),
      reorderLevel: qty(reorderLevelDec),
      reorderQuantity: qty(reorderQtyDec),
      shortageQuantity: qty(shortageDec),
      suggestedOrderQuantity: qty(suggestedOrderDec),
      standardUnitCost: money(unitCostDec),
      estimatedRestockCost: money(estCostDec),
      severity,
    });
  }

  const rank: Record<ReorderAlertRow["severity"], number> = {
    OUT_OF_STOCK: 0,
    BELOW_REORDER: 1,
    AT_REORDER: 2,
  };
  alerts.sort((a, b) => rank[a.severity] - rank[b.severity] || a.sku.localeCompare(b.sku));

  return alerts;
}

/**
 * Appends an immutable movement entry to stock_movements inside a transaction,
 * acquiring an advisory lock per (warehouseId, productId, batchNumber) and
 * rejecting negative resulting stock with 422 INSUFFICIENT_STOCK.
 */
export async function postStockMovement(
  tx: AppDatabase,
  params: PostStockMovementParams
) {
  if (!(STOCK_MOVEMENT_TYPES as readonly string[]).includes(params.movementType)) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `Invalid movementType '${params.movementType}'.`,
      400
    );
  }

  const deltaDec = dec(params.quantityDelta);
  if (deltaDec.isZero()) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Movement quantityDelta cannot be zero.",
      400
    );
  }

  if (POSITIVE_MOVEMENT_TYPES.has(params.movementType) && deltaDec.lte(0)) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `Movement type '${params.movementType}' requires a positive quantityDelta.`,
      400
    );
  }
  if (NEGATIVE_MOVEMENT_TYPES.has(params.movementType) && deltaDec.gte(0)) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `Movement type '${params.movementType}' requires a negative quantityDelta.`,
      400
    );
  }

  const [warehouse] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, params.warehouseId), eq(warehouses.tenantId, params.tenantId)));
  if (!warehouse) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Warehouse not found.", 404);
  }
  if (!warehouse.isActive) {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Warehouse '${warehouse.code}' is inactive.`,
      422
    );
  }

  const [product] = await tx
    .select()
    .from(products)
    .where(and(eq(products.id, params.productId), eq(products.tenantId, params.tenantId)));
  if (!product) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Product not found.", 404);
  }

  const normalizedBatch = normalizeBatch(params.batchNumber);

  const { currentQuantity, currentTotalValue } = await lockAndComputeBucketBalance(
    tx,
    params.tenantId,
    params.warehouseId,
    params.productId,
    normalizedBatch
  );

  const balanceAfterDec = currentQuantity.plus(deltaDec);
  if (balanceAfterDec.lt(0)) {
    throw new AppError(
      ERROR_CODES.INSUFFICIENT_STOCK,
      `Insufficient stock for '${product.sku}' at warehouse '${warehouse.code}'${normalizedBatch ? ` (batch '${normalizedBatch}')` : ""}: available ${qty(currentQuantity)}, requested ${qty(deltaDec.abs())}.`,
      422,
      {
        warehouseId: params.warehouseId,
        warehouseCode: warehouse.code,
        productId: params.productId,
        productSku: product.sku,
        batchNumber: normalizedBatch,
        availableQuantity: qty(currentQuantity),
        requestedQuantity: qty(deltaDec.abs()),
      }
    );
  }

  let unitCostDec: Decimal;
  if (params.unitCost !== undefined && params.unitCost !== null && params.unitCost !== "") {
    unitCostDec = dec(params.unitCost);
    if (unitCostDec.lt(0)) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "unitCost cannot be negative.", 400);
    }
  } else if (deltaDec.lt(0) && currentQuantity.gt(0) && currentTotalValue.gt(0)) {
    unitCostDec = currentTotalValue.dividedBy(currentQuantity);
  } else {
    unitCostDec = dec(product.standardUnitCost);
  }

  let totalValueDeltaDec = deltaDec.times(unitCostDec);
  if (
    balanceAfterDec.isZero() &&
    deltaDec.lt(0) &&
    (params.unitCost === undefined || params.unitCost === null) &&
    currentTotalValue.gt(0)
  ) {
    totalValueDeltaDec = currentTotalValue.negated();
  }

  const [created] = await tx
    .insert(stockMovements)
    .values({
      tenantId: params.tenantId,
      warehouseId: params.warehouseId,
      productId: params.productId,
      movementType: params.movementType,
      quantityDelta: qty(deltaDec),
      unitCost: money(unitCostDec),
      totalValueDelta: money(totalValueDeltaDec),
      balanceAfter: qty(balanceAfterDec),
      batchNumber: normalizedBatch,
      referenceType: params.referenceType,
      referenceId: params.referenceId,
      reason: params.reason?.trim() || null,
      createdBy: params.createdBy,
    })
    .returning();

  return created;
}

/**
 * Atomically transfers stock between two warehouses by appending TRANSFER_OUT
 * at source and TRANSFER_IN at destination inside the same transaction.
 */
export async function transferStock(tx: AppDatabase, params: TransferStockParams) {
  if (params.sourceWarehouseId === params.destinationWarehouseId) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Source and destination warehouses must be different.",
      400
    );
  }

  const qtyDec = dec(params.quantity);
  if (qtyDec.lte(0)) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Transfer quantity must be greater than zero.",
      400
    );
  }

  const normalizedBatch = normalizeBatch(params.batchNumber);
  const referenceId = crypto.randomUUID();

  // Compute source weighted-average cost inside bucket lock before issuing out
  const { currentQuantity, currentTotalValue } = await lockAndComputeBucketBalance(
    tx,
    params.tenantId,
    params.sourceWarehouseId,
    params.productId,
    normalizedBatch
  );

  const [product] = await tx
    .select({ standardUnitCost: products.standardUnitCost, sku: products.sku })
    .from(products)
    .where(and(eq(products.id, params.productId), eq(products.tenantId, params.tenantId)));
  if (!product) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Product not found.", 404);
  }

  const transferUnitCost =
    currentQuantity.gt(0) && currentTotalValue.gt(0)
      ? currentTotalValue.dividedBy(currentQuantity)
      : dec(product.standardUnitCost);

  const reasonText =
    params.reason?.trim() ||
    `Inter-warehouse transfer${normalizedBatch ? ` (Batch: ${normalizedBatch})` : ""}`;

  const transferOut = await postStockMovement(tx, {
    tenantId: params.tenantId,
    warehouseId: params.sourceWarehouseId,
    productId: params.productId,
    movementType: "TRANSFER_OUT",
    quantityDelta: qtyDec.negated(),
    unitCost: transferUnitCost,
    batchNumber: normalizedBatch,
    referenceType: "TRANSFER",
    referenceId,
    reason: reasonText,
    createdBy: params.actorUserId,
  });

  const transferIn = await postStockMovement(tx, {
    tenantId: params.tenantId,
    warehouseId: params.destinationWarehouseId,
    productId: params.productId,
    movementType: "TRANSFER_IN",
    quantityDelta: qtyDec,
    unitCost: transferUnitCost,
    batchNumber: normalizedBatch,
    referenceType: "TRANSFER",
    referenceId,
    reason: reasonText,
    createdBy: params.actorUserId,
  });

  await recordAudit(tx, {
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    actorRole: params.actorRole,
    action: "STOCK_TRANSFERRED",
    entityType: "STOCK_MOVEMENT",
    entityId: referenceId,
    afterState: {
      referenceId,
      sourceWarehouseId: params.sourceWarehouseId,
      destinationWarehouseId: params.destinationWarehouseId,
      productId: params.productId,
      productSku: product.sku,
      quantity: qty(qtyDec),
      unitCost: money(transferUnitCost),
      batchNumber: normalizedBatch,
      reason: reasonText,
      transferOutId: transferOut.id,
      transferInId: transferIn.id,
      sourceBalanceAfter: transferOut.balanceAfter,
      destinationBalanceAfter: transferIn.balanceAfter,
    },
    ipAddress: params.ipAddress ?? null,
    requestId: params.requestId ?? null,
  });

  return {
    referenceId,
    transferOut,
    transferIn,
  };
}

/**
 * Appends ADJUSTMENT_IN or ADJUSTMENT_OUT with mandatory reason and audit log.
 */
export async function adjustStock(tx: AppDatabase, params: AdjustStockParams) {
  const reason = params.reason?.trim();
  if (!reason || reason.length < 3) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "A descriptive adjustment reason (at least 3 characters) is required.",
      400
    );
  }

  const qtyDec = dec(params.quantity);
  if (qtyDec.lte(0)) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Adjustment quantity must be greater than zero.",
      400
    );
  }

  const signedDelta =
    params.adjustmentType === "ADJUSTMENT_IN" ? qtyDec : qtyDec.negated();
  const referenceId = crypto.randomUUID();
  const normalizedBatch = normalizeBatch(params.batchNumber);

  const movement = await postStockMovement(tx, {
    tenantId: params.tenantId,
    warehouseId: params.warehouseId,
    productId: params.productId,
    movementType: params.adjustmentType,
    quantityDelta: signedDelta,
    unitCost: params.unitCost ?? null,
    batchNumber: normalizedBatch,
    referenceType: "ADJUSTMENT",
    referenceId,
    reason,
    createdBy: params.actorUserId,
  });

  await recordAudit(tx, {
    tenantId: params.tenantId,
    actorUserId: params.actorUserId,
    actorRole: params.actorRole,
    action: "STOCK_ADJUSTED",
    entityType: "STOCK_MOVEMENT",
    entityId: movement.id,
    afterState: {
      movementId: movement.id,
      referenceId,
      adjustmentType: params.adjustmentType,
      warehouseId: params.warehouseId,
      productId: params.productId,
      quantityDelta: movement.quantityDelta,
      unitCost: movement.unitCost,
      totalValueDelta: movement.totalValueDelta,
      balanceAfter: movement.balanceAfter,
      batchNumber: normalizedBatch,
      reason,
    },
    ipAddress: params.ipAddress ?? null,
    requestId: params.requestId ?? null,
  });

  return movement;
}

/**
 * Lists immutable stock ledger entries with filtering and pagination.
 */
export async function getStockLedger(
  tx: AppDatabase,
  tenantId: string,
  filters: StockLedgerFilters
) {
  const conditions: SQL[] = [eq(stockMovements.tenantId, tenantId)];

  if (filters.warehouseId) {
    conditions.push(eq(stockMovements.warehouseId, filters.warehouseId));
  }
  if (filters.productId) {
    conditions.push(eq(stockMovements.productId, filters.productId));
  }
  if (filters.movementType) {
    conditions.push(eq(stockMovements.movementType, filters.movementType));
  }
  if (filters.batchNumber) {
    conditions.push(ilike(stockMovements.batchNumber, `%${filters.batchNumber.trim()}%`));
  }
  if (filters.search) {
    const q = `%${filters.search.trim()}%`;
    const searchCond = or(
      ilike(products.sku, q),
      ilike(products.name, q),
      ilike(warehouses.code, q),
      ilike(warehouses.name, q),
      ilike(stockMovements.batchNumber, q),
      ilike(stockMovements.reason, q),
      ilike(stockMovements.referenceType, q)
    );
    if (searchCond) conditions.push(searchCond);
  }

  const whereClause = and(...conditions);

  const [{ count: total }] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(stockMovements)
    .innerJoin(warehouses, eq(stockMovements.warehouseId, warehouses.id))
    .innerJoin(products, eq(stockMovements.productId, products.id))
    .where(whereClause);

  const rows = await tx
    .select({
      id: stockMovements.id,
      warehouseId: stockMovements.warehouseId,
      warehouseCode: warehouses.code,
      warehouseName: warehouses.name,
      productId: stockMovements.productId,
      productSku: products.sku,
      productName: products.name,
      unitOfMeasure: products.unitOfMeasure,
      movementType: stockMovements.movementType,
      quantityDelta: stockMovements.quantityDelta,
      unitCost: stockMovements.unitCost,
      totalValueDelta: stockMovements.totalValueDelta,
      balanceAfter: stockMovements.balanceAfter,
      batchNumber: stockMovements.batchNumber,
      referenceType: stockMovements.referenceType,
      referenceId: stockMovements.referenceId,
      reason: stockMovements.reason,
      createdBy: stockMovements.createdBy,
      createdByName: users.fullName,
      createdAt: stockMovements.createdAt,
    })
    .from(stockMovements)
    .innerJoin(warehouses, eq(stockMovements.warehouseId, warehouses.id))
    .innerJoin(products, eq(stockMovements.productId, products.id))
    .leftJoin(users, eq(stockMovements.createdBy, users.id))
    .where(whereClause)
    .orderBy(desc(stockMovements.createdAt), desc(stockMovements.id))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  return { rows, total };
}
