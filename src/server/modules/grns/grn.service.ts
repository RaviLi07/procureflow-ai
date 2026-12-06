import { and, asc, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { z } from "zod";
import type { SessionUser } from "@/lib/contracts/api";
import { ERROR_CODES, GRN_STATUSES } from "@/lib/contracts/enums";
import { dec, qty } from "@/lib/decimal";
import { assertSupplierScope } from "@/server/auth/guard";
import type { AppDatabase } from "@/server/db/client";
import {
  goodsReceiptItems,
  goodsReceipts,
  memberships,
  poItems,
  products,
  purchaseOrders,
  roles,
  stockMovements,
  suppliers,
  users,
  warehouses,
} from "@/server/db/schema";
import { AppError } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { postStockMovement } from "@/server/modules/inventory/inventory.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";
import { generateNextDocNumber } from "@/server/modules/shared/doc-number";

const RECEIVABLE_PO_STATUSES = new Set(["ISSUED", "ACKNOWLEDGED", "PARTIALLY_RECEIVED"]);

export const createGrnItemSchema = z.object({
  poItemId: z.string().uuid(),
  quantityReceived: z.coerce.number().positive("quantityReceived must be greater than 0."),
  quantityAccepted: z.coerce.number().min(0, "quantityAccepted cannot be negative."),
  quantityDamaged: z.coerce.number().min(0, "quantityDamaged cannot be negative.").default(0),
  quantityRejected: z.coerce.number().min(0, "quantityRejected cannot be negative.").default(0),
  batchNumber: z.string().trim().max(100).optional().nullable(),
  expiryDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "expiryDate must be YYYY-MM-DD.")
    .optional()
    .nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const createGrnDraftSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  warehouseId: z.string().uuid().optional(),
  deliveryChallanNumber: z.string().trim().max(100).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
  receivedAt: z.string().datetime().optional(),
  items: z.array(createGrnItemSchema).min(1, "At least one GRN line item is required."),
});

export type CreateGrnDraftInput = z.infer<typeof createGrnDraftSchema>;

export interface ListGrnsFilters {
  page: number;
  pageSize: number;
  search?: string;
  status?: string | null;
  purchaseOrderId?: string | null;
  warehouseId?: string | null;
}

export interface CreateGrnDraftParams {
  tenantId: string;
  actorUserId: string;
  actorRole: string;
  input: CreateGrnDraftInput;
  requestId?: string | null;
  ipAddress?: string | null;
}

export interface PostGrnParams {
  tenantId: string;
  grnId: string;
  actorUserId: string;
  actorRole: string;
  requestId?: string | null;
  ipAddress?: string | null;
}

/**
 * Lists GRNs with filtering, pagination, and strict SUPPLIER scoping.
 */
export async function listGrns(
  tx: AppDatabase,
  user: SessionUser,
  filters: ListGrnsFilters
) {
  const conditions: SQL[] = [eq(goodsReceipts.tenantId, user.tenantId)];

  if (user.role === "SUPPLIER") {
    if (!user.supplierId) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
        "Supplier profile is not linked to this account.",
        403
      );
    }
    conditions.push(eq(purchaseOrders.supplierId, user.supplierId));
  }

  if (filters.purchaseOrderId) {
    conditions.push(eq(goodsReceipts.purchaseOrderId, filters.purchaseOrderId));
  }
  if (filters.warehouseId) {
    conditions.push(eq(goodsReceipts.warehouseId, filters.warehouseId));
  }
  if (filters.status) {
    const statuses = filters.status
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    for (const s of statuses) {
      if (!(GRN_STATUSES as readonly string[]).includes(s)) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Invalid GRN status '${s}'.`, 400);
      }
    }
    if (statuses.length === 1) {
      conditions.push(eq(goodsReceipts.status, statuses[0]));
    } else if (statuses.length > 1) {
      conditions.push(inArray(goodsReceipts.status, statuses));
    }
  }
  if (filters.search) {
    const q = `%${filters.search.trim()}%`;
    const searchCond = or(
      ilike(goodsReceipts.grnNumber, q),
      ilike(goodsReceipts.deliveryChallanNumber, q),
      ilike(purchaseOrders.poNumber, q),
      ilike(suppliers.legalName, q),
      ilike(warehouses.name, q)
    );
    if (searchCond) conditions.push(searchCond);
  }

  const whereClause = and(...conditions);

  const [{ count: total }] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(goodsReceipts)
    .innerJoin(purchaseOrders, eq(goodsReceipts.purchaseOrderId, purchaseOrders.id))
    .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .innerJoin(warehouses, eq(goodsReceipts.warehouseId, warehouses.id))
    .where(whereClause);

  const rows = await tx
    .select({
      id: goodsReceipts.id,
      tenantId: goodsReceipts.tenantId,
      grnNumber: goodsReceipts.grnNumber,
      purchaseOrderId: goodsReceipts.purchaseOrderId,
      poNumber: purchaseOrders.poNumber,
      poStatus: purchaseOrders.status,
      supplierId: purchaseOrders.supplierId,
      supplierCode: suppliers.supplierCode,
      supplierName: suppliers.legalName,
      warehouseId: goodsReceipts.warehouseId,
      warehouseCode: warehouses.code,
      warehouseName: warehouses.name,
      receivedBy: goodsReceipts.receivedBy,
      receivedByName: users.fullName,
      deliveryChallanNumber: goodsReceipts.deliveryChallanNumber,
      status: goodsReceipts.status,
      notes: goodsReceipts.notes,
      receivedAt: goodsReceipts.receivedAt,
      postedAt: goodsReceipts.postedAt,
      createdAt: goodsReceipts.createdAt,
    })
    .from(goodsReceipts)
    .innerJoin(purchaseOrders, eq(goodsReceipts.purchaseOrderId, purchaseOrders.id))
    .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .innerJoin(warehouses, eq(goodsReceipts.warehouseId, warehouses.id))
    .leftJoin(users, eq(goodsReceipts.receivedBy, users.id))
    .where(whereClause)
    .orderBy(desc(goodsReceipts.createdAt), desc(goodsReceipts.grnNumber))
    .limit(filters.pageSize)
    .offset((filters.page - 1) * filters.pageSize);

  // Attach aggregated line quantities per GRN
  const grnIds = rows.map((r) => r.id);
  const itemSummaryMap = new Map<
    string,
    {
      lineCount: number;
      totalReceived: string;
      totalAccepted: string;
      totalDamaged: string;
      totalRejected: string;
    }
  >();

  if (grnIds.length > 0) {
    const itemStats = await tx
      .select({
        goodsReceiptId: goodsReceiptItems.goodsReceiptId,
        lineCount: sql<number>`count(*)::int`,
        sumReceived: sql<string>`COALESCE(SUM(${goodsReceiptItems.quantityReceived}), 0)::text`,
        sumAccepted: sql<string>`COALESCE(SUM(${goodsReceiptItems.quantityAccepted}), 0)::text`,
        sumDamaged: sql<string>`COALESCE(SUM(${goodsReceiptItems.quantityDamaged}), 0)::text`,
        sumRejected: sql<string>`COALESCE(SUM(${goodsReceiptItems.quantityRejected}), 0)::text`,
      })
      .from(goodsReceiptItems)
      .where(
        and(
          eq(goodsReceiptItems.tenantId, user.tenantId),
          inArray(goodsReceiptItems.goodsReceiptId, grnIds)
        )
      )
      .groupBy(goodsReceiptItems.goodsReceiptId);

    for (const s of itemStats) {
      itemSummaryMap.set(s.goodsReceiptId, {
        lineCount: s.lineCount,
        totalReceived: qty(s.sumReceived),
        totalAccepted: qty(s.sumAccepted),
        totalDamaged: qty(s.sumDamaged),
        totalRejected: qty(s.sumRejected),
      });
    }
  }

  const enriched = rows.map((r) => ({
    ...r,
    summary: itemSummaryMap.get(r.id) ?? {
      lineCount: 0,
      totalReceived: qty(0),
      totalAccepted: qty(0),
      totalDamaged: qty(0),
      totalRejected: qty(0),
    },
  }));

  return { rows: enriched, total };
}

/**
 * Fetches full GRN detail with line items and posted stock ledger movements.
 */
export async function getGrnById(tx: AppDatabase, user: SessionUser, grnId: string) {
  const [grn] = await tx
    .select()
    .from(goodsReceipts)
    .where(and(eq(goodsReceipts.id, grnId), eq(goodsReceipts.tenantId, user.tenantId)));

  if (!grn) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Goods Receipt Note not found.", 404);
  }

  const [po] = await tx
    .select()
    .from(purchaseOrders)
    .where(
      and(
        eq(purchaseOrders.id, grn.purchaseOrderId),
        eq(purchaseOrders.tenantId, user.tenantId)
      )
    );

  if (!po) {
    if (user.role === "SUPPLIER") {
      assertSupplierScope(user, null);
    }
    throw new AppError(ERROR_CODES.NOT_FOUND, "Linked Purchase Order not found.", 404);
  }

  if (user.role === "SUPPLIER") {
    assertSupplierScope(user, po.supplierId);
  }

  const [supplier] = await tx
    .select({
      id: suppliers.id,
      supplierCode: suppliers.supplierCode,
      legalName: suppliers.legalName,
      tradeName: suppliers.tradeName,
      email: suppliers.email,
      performanceScore: suppliers.performanceScore,
      onTimeDeliveryRate: suppliers.onTimeDeliveryRate,
      qualityRating: suppliers.qualityRating,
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
    .where(and(eq(warehouses.id, grn.warehouseId), eq(warehouses.tenantId, user.tenantId)));

  const [receivedByUser] = await tx
    .select({
      id: users.id,
      fullName: users.fullName,
      email: users.email,
    })
    .from(users)
    .where(eq(users.id, grn.receivedBy));

  const items = await tx
    .select({
      id: goodsReceiptItems.id,
      poItemId: goodsReceiptItems.poItemId,
      lineNumber: poItems.lineNumber,
      productId: goodsReceiptItems.productId,
      productSku: products.sku,
      productName: products.name,
      unitOfMeasure: products.unitOfMeasure,
      isBatchTracked: products.isBatchTracked,
      unit: poItems.unit,
      unitPrice: poItems.unitPrice,
      quantityOrdered: poItems.quantityOrdered,
      poQuantityReceived: poItems.quantityReceived,
      quantityReceived: goodsReceiptItems.quantityReceived,
      quantityAccepted: goodsReceiptItems.quantityAccepted,
      quantityDamaged: goodsReceiptItems.quantityDamaged,
      quantityRejected: goodsReceiptItems.quantityRejected,
      batchNumber: goodsReceiptItems.batchNumber,
      expiryDate: goodsReceiptItems.expiryDate,
      notes: goodsReceiptItems.notes,
    })
    .from(goodsReceiptItems)
    .innerJoin(poItems, eq(goodsReceiptItems.poItemId, poItems.id))
    .innerJoin(products, eq(goodsReceiptItems.productId, products.id))
    .where(
      and(
        eq(goodsReceiptItems.goodsReceiptId, grn.id),
        eq(goodsReceiptItems.tenantId, user.tenantId)
      )
    )
    .orderBy(asc(poItems.lineNumber));

  const ledgerEntries = await tx
    .select({
      id: stockMovements.id,
      warehouseId: stockMovements.warehouseId,
      productId: stockMovements.productId,
      productSku: products.sku,
      productName: products.name,
      movementType: stockMovements.movementType,
      quantityDelta: stockMovements.quantityDelta,
      unitCost: stockMovements.unitCost,
      totalValueDelta: stockMovements.totalValueDelta,
      balanceAfter: stockMovements.balanceAfter,
      batchNumber: stockMovements.batchNumber,
      createdAt: stockMovements.createdAt,
    })
    .from(stockMovements)
    .innerJoin(products, eq(stockMovements.productId, products.id))
    .where(
      and(
        eq(stockMovements.tenantId, user.tenantId),
        eq(stockMovements.referenceType, "GRN"),
        eq(stockMovements.referenceId, grn.id)
      )
    )
    .orderBy(asc(stockMovements.createdAt));

  return {
    ...grn,
    purchaseOrder: {
      id: po.id,
      poNumber: po.poNumber,
      revisionNumber: po.revisionNumber,
      status: po.status,
      expectedDeliveryDate: po.expectedDeliveryDate,
      currency: po.currency,
      totalAmount: po.totalAmount,
    },
    supplier: supplier ?? null,
    warehouse: warehouse ?? null,
    receivedByUser: receivedByUser ?? null,
    items,
    stockMovements: ledgerEntries,
  };
}

/**
 * Creates a GRN in DRAFT status without mutating stock_movements or po_items.quantityReceived.
 */
export async function createGrnDraft(tx: AppDatabase, params: CreateGrnDraftParams) {
  const { tenantId, actorUserId, actorRole, input } = params;

  const [po] = await tx
    .select()
    .from(purchaseOrders)
    .where(
      and(
        eq(purchaseOrders.id, input.purchaseOrderId),
        eq(purchaseOrders.tenantId, tenantId)
      )
    );

  if (!po) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase Order not found.", 404);
  }

  if (!RECEIVABLE_PO_STATUSES.has(po.status)) {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Purchase Order '${po.poNumber}' in status '${po.status}' cannot receive goods. Must be ISSUED, ACKNOWLEDGED, or PARTIALLY_RECEIVED.`,
      422
    );
  }

  const targetWarehouseId = input.warehouseId ?? po.warehouseId;
  const [warehouse] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, targetWarehouseId), eq(warehouses.tenantId, tenantId)));

  if (!warehouse) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Receiving warehouse not found.", 404);
  }
  if (!warehouse.isActive) {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Warehouse '${warehouse.code}' is inactive and cannot receive goods.`,
      422
    );
  }

  const poItemRows = await tx
    .select()
    .from(poItems)
    .where(
      and(eq(poItems.purchaseOrderId, po.id), eq(poItems.tenantId, tenantId))
    );
  const poItemMap = new Map(poItemRows.map((item) => [item.id, item]));

  const seenPoItemIds = new Set<string>();
  const resolvedItems: Array<{
    poItemId: string;
    productId: string;
    quantityReceived: string;
    quantityAccepted: string;
    quantityDamaged: string;
    quantityRejected: string;
    batchNumber: string | null;
    expiryDate: string | null;
    notes: string | null;
  }> = [];

  for (const item of input.items) {
    if (seenPoItemIds.has(item.poItemId)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        `Duplicate poItemId '${item.poItemId}' in GRN items.`,
        400
      );
    }
    seenPoItemIds.add(item.poItemId);

    const poItem = poItemMap.get(item.poItemId);
    if (!poItem) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        `PO item '${item.poItemId}' does not belong to Purchase Order '${po.poNumber}'.`,
        400
      );
    }

    const receivedDec = dec(item.quantityReceived);
    const acceptedDec = dec(item.quantityAccepted);
    const damagedDec = dec(item.quantityDamaged ?? 0);
    const rejectedDec = dec(item.quantityRejected ?? 0);

    if (receivedDec.lte(0)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        `Line ${poItem.lineNumber}: quantityReceived must be greater than zero.`,
        400
      );
    }

    const breakdownSum = acceptedDec.plus(damagedDec).plus(rejectedDec);
    if (!breakdownSum.eq(receivedDec)) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        `Line ${poItem.lineNumber}: quantityAccepted (${qty(acceptedDec)}) + quantityDamaged (${qty(damagedDec)}) + quantityRejected (${qty(rejectedDec)}) must equal quantityReceived (${qty(receivedDec)}).`,
        400
      );
    }

    resolvedItems.push({
      poItemId: poItem.id,
      productId: poItem.productId,
      quantityReceived: qty(receivedDec),
      quantityAccepted: qty(acceptedDec),
      quantityDamaged: qty(damagedDec),
      quantityRejected: qty(rejectedDec),
      batchNumber: item.batchNumber?.trim() || null,
      expiryDate: item.expiryDate ?? null,
      notes: item.notes?.trim() || null,
    });
  }

  const grnNumber = await generateNextDocNumber(
    tx,
    tenantId,
    "GRN",
    "goods_receipts",
    "grn_number"
  );

  const [createdGrn] = await tx
    .insert(goodsReceipts)
    .values({
      tenantId,
      grnNumber,
      purchaseOrderId: po.id,
      warehouseId: targetWarehouseId,
      receivedBy: actorUserId,
      deliveryChallanNumber: input.deliveryChallanNumber?.trim() || null,
      status: "DRAFT",
      notes: input.notes?.trim() || null,
      receivedAt: input.receivedAt ? new Date(input.receivedAt) : new Date(),
    })
    .returning();

  const insertedItems = await tx
    .insert(goodsReceiptItems)
    .values(
      resolvedItems.map((item) => ({
        tenantId,
        goodsReceiptId: createdGrn.id,
        poItemId: item.poItemId,
        productId: item.productId,
        quantityReceived: item.quantityReceived,
        quantityAccepted: item.quantityAccepted,
        quantityDamaged: item.quantityDamaged,
        quantityRejected: item.quantityRejected,
        batchNumber: item.batchNumber,
        expiryDate: item.expiryDate,
        notes: item.notes,
      }))
    )
    .returning();

  await recordAudit(tx, {
    tenantId,
    actorUserId,
    actorRole,
    action: "GRN_CREATED",
    entityType: "GOODS_RECEIPT",
    entityId: createdGrn.id,
    afterState: {
      grnNumber: createdGrn.grnNumber,
      purchaseOrderId: po.id,
      poNumber: po.poNumber,
      warehouseId: targetWarehouseId,
      status: createdGrn.status,
      itemCount: insertedItems.length,
    },
    ipAddress: params.ipAddress ?? null,
    requestId: params.requestId ?? null,
  });

  return {
    ...createdGrn,
    items: insertedItems,
  };
}

/**
 * Posts a DRAFT GRN inside a transaction with FOR UPDATE row locking on the GRN,
 * Purchase Order, and PO line items to prevent concurrent over-receipt.
 * Stock increases ONLY here via immutable stock_movements entries.
 */
export async function postGrn(tx: AppDatabase, params: PostGrnParams) {
  const { tenantId, grnId, actorUserId, actorRole } = params;

  // 1. Lock the GRN row FOR UPDATE
  await tx.execute(
    sql`SELECT id FROM goods_receipts WHERE id = ${grnId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`
  );

  const [grn] = await tx
    .select()
    .from(goodsReceipts)
    .where(and(eq(goodsReceipts.id, grnId), eq(goodsReceipts.tenantId, tenantId)));

  if (!grn) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Goods Receipt Note not found.", 404);
  }

  if (grn.status !== "DRAFT") {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `GRN '${grn.grnNumber}' cannot be posted because its current status is '${grn.status}'.`,
      422
    );
  }

  // 2. Lock the Purchase Order and its po_items rows FOR UPDATE to prevent concurrent over-receipt
  await tx.execute(
    sql`SELECT id FROM purchase_orders WHERE id = ${grn.purchaseOrderId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`
  );
  await tx.execute(
    sql`SELECT id FROM po_items WHERE purchase_order_id = ${grn.purchaseOrderId}::uuid AND tenant_id = ${tenantId}::uuid FOR UPDATE`
  );

  const [po] = await tx
    .select()
    .from(purchaseOrders)
    .where(
      and(
        eq(purchaseOrders.id, grn.purchaseOrderId),
        eq(purchaseOrders.tenantId, tenantId)
      )
    );

  if (!po) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Linked Purchase Order not found.", 404);
  }

  if (!RECEIVABLE_PO_STATUSES.has(po.status)) {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Purchase Order '${po.poNumber}' is in status '${po.status}' and cannot accept goods receipts.`,
      422
    );
  }

  const allPoItems = await tx
    .select()
    .from(poItems)
    .where(
      and(eq(poItems.purchaseOrderId, po.id), eq(poItems.tenantId, tenantId))
    )
    .orderBy(asc(poItems.lineNumber));
  const poItemMap = new Map(allPoItems.map((item) => [item.id, item]));

  const grnItems = await tx
    .select()
    .from(goodsReceiptItems)
    .where(
      and(
        eq(goodsReceiptItems.goodsReceiptId, grn.id),
        eq(goodsReceiptItems.tenantId, tenantId)
      )
    );

  if (grnItems.length === 0) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `GRN '${grn.grnNumber}' has no line items to post.`,
      400
    );
  }

  // 3. Validate no over-receipt across every line item before applying mutations
  for (const item of grnItems) {
    const poItem = poItemMap.get(item.poItemId);
    if (!poItem) {
      throw new AppError(
        ERROR_CODES.NOT_FOUND,
        `Referenced PO item '${item.poItemId}' not found on PO '${po.poNumber}'.`,
        404
      );
    }

    const currentReceivedDec = dec(poItem.quantityReceived);
    const acceptedDec = dec(item.quantityAccepted);
    const orderedDec = dec(poItem.quantityOrdered);
    const projectedReceivedDec = currentReceivedDec.plus(acceptedDec);

    if (projectedReceivedDec.gt(orderedDec)) {
      throw new AppError(
        ERROR_CODES.INVALID_STATE_TRANSITION,
        `Over-receipt rejected on PO '${po.poNumber}' line ${poItem.lineNumber}: ordered ${qty(orderedDec)}, already received ${qty(currentReceivedDec)}, attempting to accept ${qty(acceptedDec)}.`,
        422,
        {
          poItemId: poItem.id,
          lineNumber: poItem.lineNumber,
          quantityOrdered: qty(orderedDec),
          alreadyReceived: qty(currentReceivedDec),
          attemptingAccepted: qty(acceptedDec),
        }
      );
    }
  }

  // 4. Mark GRN POSTED
  const now = new Date();
  const [postedGrn] = await tx
    .update(goodsReceipts)
    .set({
      status: "POSTED",
      postedAt: now,
    })
    .where(and(eq(goodsReceipts.id, grn.id), eq(goodsReceipts.tenantId, tenantId)))
    .returning();

  // 5. Post stock_movements ONLY for quantityAccepted > 0 & increment po_items.quantityReceived
  const createdMovements = [];
  const updatedPoReceivedMap = new Map<string, Decimal>();
  for (const poItem of allPoItems) {
    updatedPoReceivedMap.set(poItem.id, dec(poItem.quantityReceived));
  }

  let totalReceivedOnGrn = dec(0);
  let totalAcceptedOnGrn = dec(0);

  for (const item of grnItems) {
    const poItem = poItemMap.get(item.poItemId)!;
    const receivedDec = dec(item.quantityReceived);
    const acceptedDec = dec(item.quantityAccepted);
    totalReceivedOnGrn = totalReceivedOnGrn.plus(receivedDec);
    totalAcceptedOnGrn = totalAcceptedOnGrn.plus(acceptedDec);

    if (acceptedDec.gt(0)) {
      const movement = await postStockMovement(tx, {
        tenantId,
        warehouseId: grn.warehouseId,
        productId: item.productId,
        movementType: "GRN_RECEIPT",
        quantityDelta: acceptedDec,
        unitCost: poItem.unitPrice,
        batchNumber: item.batchNumber,
        referenceType: "GRN",
        referenceId: grn.id,
        reason: `GRN ${grn.grnNumber} posted against PO ${po.poNumber} (Line ${poItem.lineNumber})`,
        createdBy: actorUserId,
      });
      createdMovements.push(movement);

      const newReceivedDec = updatedPoReceivedMap.get(poItem.id)!.plus(acceptedDec);
      updatedPoReceivedMap.set(poItem.id, newReceivedDec);

      await tx
        .update(poItems)
        .set({
          quantityReceived: qty(newReceivedDec),
        })
        .where(and(eq(poItems.id, poItem.id), eq(poItems.tenantId, tenantId)));
    }
  }

  // 6. Update Purchase Order status (RECEIVED vs PARTIALLY_RECEIVED)
  const allItemsFullyReceived = allPoItems.every((poItem) => {
    const receivedAfter = updatedPoReceivedMap.get(poItem.id) ?? dec(poItem.quantityReceived);
    return receivedAfter.gte(dec(poItem.quantityOrdered));
  });

  const anyItemReceived = allPoItems.some((poItem) => {
    const receivedAfter = updatedPoReceivedMap.get(poItem.id) ?? dec(poItem.quantityReceived);
    return receivedAfter.gt(0);
  });

  const nextPoStatus = allItemsFullyReceived
    ? "RECEIVED"
    : anyItemReceived
      ? "PARTIALLY_RECEIVED"
      : po.status;

  if (nextPoStatus !== po.status) {
    await tx
      .update(purchaseOrders)
      .set({
        status: nextPoStatus,
        updatedAt: now,
      })
      .where(and(eq(purchaseOrders.id, po.id), eq(purchaseOrders.tenantId, tenantId)));
  }

  // 7. Update Supplier delivery & quality metrics
  const [supplier] = await tx
    .select()
    .from(suppliers)
    .where(and(eq(suppliers.id, po.supplierId), eq(suppliers.tenantId, tenantId)));

  let supplierMetricsAfter: Record<string, string> | null = null;
  if (supplier) {
    const receivedDateStr = grn.receivedAt.toISOString().slice(0, 10);
    const isOnTime = receivedDateStr <= po.expectedDeliveryDate;
    const onTimeScore = isOnTime ? dec(100) : dec(0);

    const grnQualityPct = totalReceivedOnGrn.gt(0)
      ? totalAcceptedOnGrn.dividedBy(totalReceivedOnGrn).times(100)
      : dec(100);

    const nextOnTime = Decimal.min(
      dec(100),
      Decimal.max(
        dec(0),
        dec(supplier.onTimeDeliveryRate).times(0.8).plus(onTimeScore.times(0.2))
      )
    );
    const nextQuality = Decimal.min(
      dec(100),
      Decimal.max(
        dec(0),
        dec(supplier.qualityRating).times(0.8).plus(grnQualityPct.times(0.2))
      )
    );
    const nextPerformance = nextOnTime.times(0.5).plus(nextQuality.times(0.5));

    await tx
      .update(suppliers)
      .set({
        onTimeDeliveryRate: nextOnTime.toFixed(4),
        qualityRating: nextQuality.toFixed(4),
        performanceScore: nextPerformance.toFixed(4),
        updatedAt: now,
      })
      .where(and(eq(suppliers.id, supplier.id), eq(suppliers.tenantId, tenantId)));

    supplierMetricsAfter = {
      onTimeDeliveryRate: nextOnTime.toFixed(4),
      qualityRating: nextQuality.toFixed(4),
      performanceScore: nextPerformance.toFixed(4),
    };
  }

  // 8. Notifications (PO creator, Finance/Procurement managers, and Supplier users)
  const internalNotifyMembers = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .innerJoin(roles, eq(memberships.roleId, roles.id))
    .where(
      and(
        eq(memberships.tenantId, tenantId),
        eq(memberships.status, "ACTIVE"),
        inArray(roles.key, ["PROCUREMENT_MANAGER", "FINANCE_EXECUTIVE"])
      )
    );

  const supplierMembers = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.tenantId, tenantId),
        eq(memberships.supplierId, po.supplierId),
        eq(memberships.status, "ACTIVE")
      )
    );

  const notifyUserIds = [
    po.createdBy,
    ...internalNotifyMembers.map((m) => m.userId),
    ...supplierMembers.map((m) => m.userId),
  ];

  await createNotifications(tx, {
    tenantId,
    userIds: notifyUserIds,
    title: `GRN ${grn.grnNumber} Posted to Stock Ledger`,
    message: `Goods Receipt ${grn.grnNumber} for PO ${po.poNumber} has been posted (${qty(totalAcceptedOnGrn)} accepted). PO status is now ${nextPoStatus}.`,
    type: "GRN_POSTED",
    entityType: "GOODS_RECEIPT",
    entityId: grn.id,
  });

  // 9. Audit log
  await recordAudit(tx, {
    tenantId,
    actorUserId,
    actorRole,
    action: "GRN_POSTED",
    entityType: "GOODS_RECEIPT",
    entityId: grn.id,
    beforeState: {
      grnStatus: grn.status,
      poStatus: po.status,
    },
    afterState: {
      grnStatus: postedGrn.status,
      postedAt: postedGrn.postedAt?.toISOString() ?? null,
      poStatus: nextPoStatus,
      totalReceived: qty(totalReceivedOnGrn),
      totalAccepted: qty(totalAcceptedOnGrn),
      stockMovementCount: createdMovements.length,
      ...(supplierMetricsAfter ? { supplierMetrics: supplierMetricsAfter } : {}),
    },
    ipAddress: params.ipAddress ?? null,
    requestId: params.requestId ?? null,
  });

  return {
    ...postedGrn,
    purchaseOrderStatus: nextPoStatus,
    items: grnItems,
    stockMovements: createdMovements,
  };
}
