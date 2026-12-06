import { and, asc, desc, eq, gte, inArray, lte, ne, or, sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import { uuidSchema, type SessionUser } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { dec, money } from "@/lib/decimal";
import type { AppDatabase } from "@/server/db/client";
import {
  budgets,
  departments,
  invoiceItems,
  invoices,
  poItems,
  products,
  purchaseOrders,
  requisitionItems,
  requisitions,
  suppliers,
  tenants,
} from "@/server/db/schema";
import { AppError } from "@/server/http/response";
import {
  getReorderAlerts,
  getStockBalances,
  type ReorderAlertRow,
} from "@/server/modules/inventory/inventory.service";

export interface AnalyticsFilters {
  startDate?: string | null;
  endDate?: string | null;
  departmentId?: string | null;
  supplierId?: string | null;
  categoryId?: string | null;
  fiscalYear?: string | null;
}

export interface AnalyticsSummary {
  totalProcurementSpend: string;
  monthlyPurchasingTotal: string;
  pendingRequisitions: number;
  approvedRequisitions: number;
  activePurchaseOrders: number;
  pendingDeliveries: number;
  totalInventoryValuation: string;
  stockShortageCount: number;
  budgetAllocated: string;
  budgetReserved: string;
  budgetSpent: string;
  budgetUtilizationPct: number;
}

export interface MonthlyTrendRow {
  month: string;
  poSpend: string;
  invoiceSpend: string;
  orderCount: number;
}

export interface DepartmentSpendRow {
  departmentId: string;
  departmentCode: string;
  departmentName: string;
  allocated: string;
  reserved: string;
  spent: string;
  utilizationPct: number;
  requisitionCount: number;
}

export interface SupplierPerformanceRow {
  supplierId: string;
  supplierCode: string;
  legalName: string;
  performanceScore: string;
  onTimeDeliveryRate: string;
  qualityRating: string;
  poCount: number;
  totalSpend: string;
}

export interface ProcurementAnalyticsResult {
  currency: string;
  fiscalYears: string[];
  appliedFilters: {
    startDate: string | null;
    endDate: string | null;
    departmentId: string | null;
    supplierId: string | null;
    categoryId: string | null;
    fiscalYear: string | null;
  };
  summary: AnalyticsSummary;
  monthlyTrends: MonthlyTrendRow[];
  departmentSpend: DepartmentSpendRow[];
  supplierPerformance: SupplierPerformanceRow[];
  inventoryHealth: {
    totalValuation: string;
    shortageItems: ReorderAlertRow[];
  };
  recentDiscrepancies: number;
}

const COMMITTED_PO_STATUSES = [
  "APPROVED",
  "ISSUED",
  "ACKNOWLEDGED",
  "PARTIALLY_RECEIVED",
  "RECEIVED",
  "CLOSED",
] as const;

const ACTIVE_PO_STATUSES = [
  "PENDING_APPROVAL",
  "APPROVED",
  "ISSUED",
  "ACKNOWLEDGED",
  "PARTIALLY_RECEIVED",
] as const;

const PENDING_DELIVERY_PO_STATUSES = [
  "ISSUED",
  "ACKNOWLEDGED",
  "PARTIALLY_RECEIVED",
] as const;

const PENDING_REQ_STATUSES = ["SUBMITTED", "PENDING_APPROVAL"] as const;
const APPROVED_REQ_STATUSES = ["APPROVED", "RFQ_CREATED", "PO_ISSUED", "CLOSED"] as const;

function normalizeDateParam(value: string | null | undefined, fieldName: string): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const parsed = new Date(`${trimmed}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== trimmed) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        `Invalid ${fieldName} calendar date '${trimmed}'.`,
        400
      );
    }
    return trimmed;
  }
  const isoParsed = new Date(trimmed);
  if (Number.isNaN(isoParsed.getTime())) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      `Invalid ${fieldName} format. Expected YYYY-MM-DD.`,
      400
    );
  }
  return isoParsed.toISOString().slice(0, 10);
}

function normalizeUuidParam(value: string | null | undefined, fieldName: string): string | null {
  const trimmed = value?.trim();
  if (!trimmed) return null;
  if (!uuidSchema.safeParse(trimmed).success) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Invalid ${fieldName} UUID.`, 400);
  }
  return trimmed;
}

/**
 * Parses and validates analytics query parameters from an HTTP request URL.
 */
export function parseAnalyticsFiltersFromUrl(reqUrl: string): AnalyticsFilters {
  const url = new URL(reqUrl);
  const startDate = normalizeDateParam(url.searchParams.get("startDate"), "startDate");
  const endDate = normalizeDateParam(url.searchParams.get("endDate"), "endDate");
  if (startDate && endDate && startDate > endDate) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "startDate cannot be after endDate.",
      400
    );
  }

  const departmentId = normalizeUuidParam(url.searchParams.get("departmentId"), "departmentId");
  const supplierId = normalizeUuidParam(url.searchParams.get("supplierId"), "supplierId");
  const categoryId = normalizeUuidParam(url.searchParams.get("categoryId"), "categoryId");
  const fiscalYearRaw = url.searchParams.get("fiscalYear")?.trim() || null;
  if (fiscalYearRaw && fiscalYearRaw.length > 20) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid fiscalYear filter.", 400);
  }

  return {
    startDate,
    endDate,
    departmentId,
    supplierId,
    categoryId,
    fiscalYear: fiscalYearRaw,
  };
}

/**
 * Converts a fiscal year label (e.g. "FY2026-27" or "2026") into UTC date bounds
 * based on the tenant's fiscalYearStartMonth (default April = 4).
 */
function resolveFiscalYearDateBounds(
  fiscalYear: string | null | undefined,
  fiscalYearStartMonth: number
): { fyStart: string; fyEnd: string } | null {
  if (!fiscalYear) return null;
  const trimmed = fiscalYear.trim();
  const rangeMatch = /^(?:FY)?\s*(\d{4})\s*[-/]\s*(\d{2,4})$/i.exec(trimmed);
  const singleMatch = /^(?:FY)?\s*(\d{4})$/i.exec(trimmed);

  let startYear: number | null = null;
  if (rangeMatch) {
    startYear = Number(rangeMatch[1]);
  } else if (singleMatch) {
    startYear = Number(singleMatch[1]);
  }
  if (!startYear || !Number.isInteger(startYear) || startYear < 2000 || startYear > 2100) {
    return null;
  }

  const startMonth = Math.min(12, Math.max(1, fiscalYearStartMonth || 4));
  const start = new Date(Date.UTC(startYear, startMonth - 1, 1));
  const end = new Date(Date.UTC(startYear + 1, startMonth - 1, 0));
  return {
    fyStart: start.toISOString().slice(0, 10),
    fyEnd: end.toISOString().slice(0, 10),
  };
}

function maxDateStr(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a > b ? a : b;
}

function minDateStr(a: string | null, b: string | null): string | null {
  if (!a) return b;
  if (!b) return a;
  return a < b ? a : b;
}

function calcUtilizationPct(allocated: Decimal, reserved: Decimal, spent: Decimal): number {
  if (allocated.lte(0)) return 0;
  return Number(reserved.plus(spent).dividedBy(allocated).times(100).toFixed(2));
}

/**
 * Computes live PostgreSQL procurement, budget, supplier, invoice, and inventory analytics
 * scoped strictly by tenant, role, and optional filters inside the active transaction.
 */
export async function getProcurementAnalytics(
  tx: AppDatabase,
  user: SessionUser,
  rawFilters: AnalyticsFilters = {}
): Promise<ProcurementAnalyticsResult> {
  const startDate = normalizeDateParam(rawFilters.startDate, "startDate");
  const endDate = normalizeDateParam(rawFilters.endDate, "endDate");
  if (startDate && endDate && startDate > endDate) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "startDate cannot be after endDate.",
      400
    );
  }

  const requestedDepartmentId = normalizeUuidParam(rawFilters.departmentId, "departmentId");
  const supplierId = normalizeUuidParam(rawFilters.supplierId, "supplierId");
  const categoryId = normalizeUuidParam(rawFilters.categoryId, "categoryId");
  const fiscalYear = rawFilters.fiscalYear?.trim() || null;

  if (user.role === "SUPPLIER") {
    throw new AppError(
      ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
      "Supplier accounts do not have access to internal procurement analytics.",
      403
    );
  }

  if (user.role === "DEPARTMENT_MANAGER") {
    if (requestedDepartmentId && requestedDepartmentId !== user.departmentId) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
        "Access restricted to analytics within your assigned department.",
        403
      );
    }
  }

  const isDeptManagerWithoutDept = user.role === "DEPARTMENT_MANAGER" && !user.departmentId;
  const effectiveDepartmentId =
    user.role === "DEPARTMENT_MANAGER" ? user.departmentId : requestedDepartmentId;

  const [tenantRow] = await tx
    .select({
      currency: tenants.currency,
      fiscalYearStartMonth: tenants.fiscalYearStartMonth,
    })
    .from(tenants)
    .where(eq(tenants.id, user.tenantId));

  const currency = tenantRow?.currency ?? "INR";
  const fiscalYearStartMonth = tenantRow?.fiscalYearStartMonth ?? 4;

  const fyBounds = resolveFiscalYearDateBounds(fiscalYear, fiscalYearStartMonth);
  const effectiveStartDate = maxDateStr(startDate, fyBounds?.fyStart ?? null);
  const effectiveEndDate = minDateStr(endDate, fyBounds?.fyEnd ?? null);

  const startTimestamp = effectiveStartDate ? new Date(`${effectiveStartDate}T00:00:00.000Z`) : null;
  const endTimestamp = effectiveEndDate ? new Date(`${effectiveEndDate}T23:59:59.999Z`) : null;

  // Fetch available fiscal years from tenant budgets
  const fyRows = await tx
    .selectDistinct({ fiscalYear: budgets.fiscalYear })
    .from(budgets)
    .where(eq(budgets.tenantId, user.tenantId))
    .orderBy(desc(budgets.fiscalYear));
  const fiscalYears = fyRows.map((r) => r.fiscalYear);

  // Build department scope SQL predicate
  const deptPredicate = (col: typeof requisitions.departmentId | typeof budgets.departmentId | typeof departments.id): SQL | null => {
    if (isDeptManagerWithoutDept) return sql`1 = 0`;
    if (effectiveDepartmentId) return eq(col, effectiveDepartmentId);
    return null;
  };

  // 1. Requisitions aggregation (counts & department requisitionCount)
  const reqConditions: SQL[] = [eq(requisitions.tenantId, user.tenantId)];
  const reqDeptCond = deptPredicate(requisitions.departmentId);
  if (reqDeptCond) reqConditions.push(reqDeptCond);
  if (startTimestamp) reqConditions.push(gte(requisitions.createdAt, startTimestamp));
  if (endTimestamp) reqConditions.push(lte(requisitions.createdAt, endTimestamp));
  if (categoryId) {
    const catCond = or(
      eq(requisitions.categoryId, categoryId),
      sql`EXISTS (SELECT 1 FROM ${requisitionItems} ri INNER JOIN ${products} p ON ri.product_id = p.id WHERE ri.requisition_id = ${requisitions.id} AND p.category_id = ${categoryId})`
    );
    if (catCond) reqConditions.push(catCond);
  }
  if (supplierId) {
    reqConditions.push(
      sql`EXISTS (SELECT 1 FROM ${purchaseOrders} po WHERE po.requisition_id = ${requisitions.id} AND po.tenant_id = ${user.tenantId} AND po.supplier_id = ${supplierId})`
    );
  }

  const reqGrouped = await tx
    .select({
      departmentId: requisitions.departmentId,
      status: requisitions.status,
      cnt: sql<number>`count(*)::int`,
    })
    .from(requisitions)
    .where(and(...reqConditions))
    .groupBy(requisitions.departmentId, requisitions.status);

  let pendingRequisitions = 0;
  let approvedRequisitions = 0;
  const reqCountByDept = new Map<string, number>();

  for (const row of reqGrouped) {
    const cnt = Number(row.cnt) || 0;
    reqCountByDept.set(row.departmentId, (reqCountByDept.get(row.departmentId) ?? 0) + cnt);
    if ((PENDING_REQ_STATUSES as readonly string[]).includes(row.status)) {
      pendingRequisitions += cnt;
    } else if ((APPROVED_REQ_STATUSES as readonly string[]).includes(row.status)) {
      approvedRequisitions += cnt;
    }
  }

  // 2. Purchase Orders aggregation (KPIs + monthly PO trends)
  const poConditions: SQL[] = [eq(purchaseOrders.tenantId, user.tenantId)];
  const poDeptCond = deptPredicate(requisitions.departmentId);
  if (poDeptCond) poConditions.push(poDeptCond);
  if (supplierId) poConditions.push(eq(purchaseOrders.supplierId, supplierId));
  if (startTimestamp) poConditions.push(gte(purchaseOrders.createdAt, startTimestamp));
  if (endTimestamp) poConditions.push(lte(purchaseOrders.createdAt, endTimestamp));
  if (categoryId) {
    const catCond = or(
      eq(requisitions.categoryId, categoryId),
      sql`EXISTS (SELECT 1 FROM ${poItems} pi INNER JOIN ${products} p ON pi.product_id = p.id WHERE pi.purchase_order_id = ${purchaseOrders.id} AND p.category_id = ${categoryId})`
    );
    if (catCond) poConditions.push(catCond);
  }

  const poMonthExpr = sql<string>`to_char(${purchaseOrders.createdAt} AT TIME ZONE 'UTC', 'YYYY-MM')`;
  const poGrouped = await tx
    .select({
      month: poMonthExpr,
      status: purchaseOrders.status,
      cnt: sql<number>`count(*)::int`,
      totalAmount: sql<string>`COALESCE(SUM(${purchaseOrders.totalAmount}), 0)::text`,
    })
    .from(purchaseOrders)
    .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
    .where(and(...poConditions))
    .groupBy(poMonthExpr, purchaseOrders.status)
    .orderBy(asc(poMonthExpr));

  const currentMonth = new Date().toISOString().slice(0, 7);
  const targetMonth = endDate
    ? endDate.slice(0, 7)
    : effectiveEndDate && effectiveEndDate.slice(0, 7) < currentMonth
      ? effectiveEndDate.slice(0, 7)
      : currentMonth;

  let totalSpendDec = dec(0);
  let monthlySpendDec = dec(0);
  let activePurchaseOrders = 0;
  let pendingDeliveries = 0;

  const monthlyMap = new Map<
    string,
    { poSpend: Decimal; invoiceSpend: Decimal; orderCount: number }
  >();

  const ensureMonthBucket = (month: string) => {
    let bucket = monthlyMap.get(month);
    if (!bucket) {
      bucket = { poSpend: dec(0), invoiceSpend: dec(0), orderCount: 0 };
      monthlyMap.set(month, bucket);
    }
    return bucket;
  };

  for (const row of poGrouped) {
    const cnt = Number(row.cnt) || 0;
    const amtDec = dec(row.totalAmount);

    if ((ACTIVE_PO_STATUSES as readonly string[]).includes(row.status)) {
      activePurchaseOrders += cnt;
    }
    if ((PENDING_DELIVERY_PO_STATUSES as readonly string[]).includes(row.status)) {
      pendingDeliveries += cnt;
    }
    if ((COMMITTED_PO_STATUSES as readonly string[]).includes(row.status)) {
      totalSpendDec = totalSpendDec.plus(amtDec);
      if (row.month === targetMonth) {
        monthlySpendDec = monthlySpendDec.plus(amtDec);
      }
      const bucket = ensureMonthBucket(row.month);
      bucket.poSpend = bucket.poSpend.plus(amtDec);
      bucket.orderCount += cnt;
    }
  }

  // 3. Supplier PO spend & count aggregation
  const supplierPoRows = await tx
    .select({
      supplierId: purchaseOrders.supplierId,
      poCount: sql<number>`count(*)::int`,
      totalSpend: sql<string>`COALESCE(SUM(${purchaseOrders.totalAmount}), 0)::text`,
    })
    .from(purchaseOrders)
    .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
    .where(
      and(
        ...poConditions,
        inArray(purchaseOrders.status, [...COMMITTED_PO_STATUSES])
      )
    )
    .groupBy(purchaseOrders.supplierId);

  const supplierAggMap = new Map<string, { poCount: number; totalSpend: Decimal }>();
  for (const row of supplierPoRows) {
    supplierAggMap.set(row.supplierId, {
      poCount: Number(row.poCount) || 0,
      totalSpend: dec(row.totalSpend),
    });
  }

  const supplierFilterConds: SQL[] = [eq(suppliers.tenantId, user.tenantId)];
  if (supplierId) supplierFilterConds.push(eq(suppliers.id, supplierId));

  const supplierRows = await tx
    .select({
      id: suppliers.id,
      supplierCode: suppliers.supplierCode,
      legalName: suppliers.legalName,
      performanceScore: suppliers.performanceScore,
      onTimeDeliveryRate: suppliers.onTimeDeliveryRate,
      qualityRating: suppliers.qualityRating,
    })
    .from(suppliers)
    .where(and(...supplierFilterConds))
    .orderBy(asc(suppliers.legalName));

  const supplierPerformance: SupplierPerformanceRow[] = supplierRows
    .map((sup) => {
      const agg = supplierAggMap.get(sup.id);
      return {
        supplierId: sup.id,
        supplierCode: sup.supplierCode,
        legalName: sup.legalName,
        performanceScore: dec(sup.performanceScore).toFixed(2),
        onTimeDeliveryRate: dec(sup.onTimeDeliveryRate).toFixed(2),
        qualityRating: dec(sup.qualityRating).toFixed(2),
        poCount: agg?.poCount ?? 0,
        totalSpend: money(agg?.totalSpend ?? 0),
      };
    })
    .sort((a, b) => {
      const spendCmp = dec(b.totalSpend).comparedTo(dec(a.totalSpend));
      if (spendCmp !== 0) return spendCmp;
      const scoreCmp = dec(b.performanceScore).comparedTo(dec(a.performanceScore));
      if (scoreCmp !== 0) return scoreCmp;
      return a.legalName.localeCompare(b.legalName);
    });

  // 4. Invoices aggregation (monthly invoiceSpend + recentDiscrepancies)
  const invConditions: SQL[] = [eq(invoices.tenantId, user.tenantId)];
  const invDeptCond = deptPredicate(requisitions.departmentId);
  if (invDeptCond) invConditions.push(invDeptCond);
  if (supplierId) invConditions.push(eq(invoices.supplierId, supplierId));
  if (effectiveStartDate) invConditions.push(gte(invoices.invoiceDate, effectiveStartDate));
  if (effectiveEndDate) invConditions.push(lte(invoices.invoiceDate, effectiveEndDate));
  if (categoryId) {
    const catCond = or(
      eq(requisitions.categoryId, categoryId),
      sql`EXISTS (SELECT 1 FROM ${invoiceItems} ii INNER JOIN ${products} p ON ii.product_id = p.id WHERE ii.invoice_id = ${invoices.id} AND p.category_id = ${categoryId})`,
      sql`EXISTS (SELECT 1 FROM ${poItems} pi INNER JOIN ${products} p ON pi.product_id = p.id WHERE pi.purchase_order_id = ${purchaseOrders.id} AND p.category_id = ${categoryId})`
    );
    if (catCond) invConditions.push(catCond);
  }

  const invMonthExpr = sql<string>`to_char(${invoices.invoiceDate}::timestamp, 'YYYY-MM')`;
  const invMonthlyRows = await tx
    .select({
      month: invMonthExpr,
      totalAmount: sql<string>`COALESCE(SUM(${invoices.totalAmount}), 0)::text`,
    })
    .from(invoices)
    .innerJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
    .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
    .where(and(...invConditions, ne(invoices.status, "REJECTED")))
    .groupBy(invMonthExpr)
    .orderBy(asc(invMonthExpr));

  for (const row of invMonthlyRows) {
    if (!row.month) continue;
    const bucket = ensureMonthBucket(row.month);
    bucket.invoiceSpend = bucket.invoiceSpend.plus(dec(row.totalAmount));
  }

  const [discrepancyAgg] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(invoices)
    .innerJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
    .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
    .where(and(...invConditions, eq(invoices.status, "DISCREPANCY_FLAGGED")));

  const recentDiscrepancies = Number(discrepancyAgg?.count ?? 0);

  const monthlyTrends: MonthlyTrendRow[] = Array.from(monthlyMap.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([month, bucket]) => ({
      month,
      poSpend: money(bucket.poSpend),
      invoiceSpend: money(bucket.invoiceSpend),
      orderCount: bucket.orderCount,
    }));

  // 5. Departments & Budgets aggregation
  const deptConditions: SQL[] = [eq(departments.tenantId, user.tenantId)];
  const deptScopeCond = deptPredicate(departments.id);
  if (deptScopeCond) deptConditions.push(deptScopeCond);

  const deptRows = await tx
    .select({
      id: departments.id,
      code: departments.code,
      name: departments.name,
    })
    .from(departments)
    .where(and(...deptConditions))
    .orderBy(asc(departments.name));

  const budgetConditions: SQL[] = [eq(budgets.tenantId, user.tenantId)];
  const budgetDeptCond = deptPredicate(budgets.departmentId);
  if (budgetDeptCond) budgetConditions.push(budgetDeptCond);
  if (fiscalYear) budgetConditions.push(eq(budgets.fiscalYear, fiscalYear));
  if (categoryId) budgetConditions.push(eq(budgets.categoryId, categoryId));

  const budgetGrouped = await tx
    .select({
      departmentId: budgets.departmentId,
      allocated: sql<string>`COALESCE(SUM(${budgets.allocatedAmount}), 0)::text`,
      reserved: sql<string>`COALESCE(SUM(${budgets.reservedAmount}), 0)::text`,
      spent: sql<string>`COALESCE(SUM(${budgets.spentAmount}), 0)::text`,
    })
    .from(budgets)
    .where(and(...budgetConditions))
    .groupBy(budgets.departmentId);

  const budgetByDept = new Map<
    string,
    { allocated: Decimal; reserved: Decimal; spent: Decimal }
  >();

  let totalAllocatedDec = dec(0);
  let totalReservedDec = dec(0);
  let totalSpentDec = dec(0);

  for (const row of budgetGrouped) {
    const allocated = dec(row.allocated);
    const reserved = dec(row.reserved);
    const spent = dec(row.spent);
    budgetByDept.set(row.departmentId, { allocated, reserved, spent });
    totalAllocatedDec = totalAllocatedDec.plus(allocated);
    totalReservedDec = totalReservedDec.plus(reserved);
    totalSpentDec = totalSpentDec.plus(spent);
  }

  const departmentSpend: DepartmentSpendRow[] = deptRows.map((dept) => {
    const b = budgetByDept.get(dept.id);
    const allocated = b?.allocated ?? dec(0);
    const reserved = b?.reserved ?? dec(0);
    const spent = b?.spent ?? dec(0);
    return {
      departmentId: dept.id,
      departmentCode: dept.code,
      departmentName: dept.name,
      allocated: money(allocated),
      reserved: money(reserved),
      spent: money(spent),
      utilizationPct: calcUtilizationPct(allocated, reserved, spent),
      requisitionCount: reqCountByDept.get(dept.id) ?? 0,
    };
  });

  // 6. Live Inventory Health via inventory.service.ts
  const [stockBalances, reorderAlerts] = await Promise.all([
    getStockBalances(tx, user.tenantId, { includeZero: false }),
    getReorderAlerts(tx, user.tenantId),
  ]);

  let totalInventoryValuation = stockBalances.summary.totalValuation;
  let shortageItems = reorderAlerts;

  if (categoryId) {
    const categoryProducts = await tx
      .select({ id: products.id })
      .from(products)
      .where(and(eq(products.tenantId, user.tenantId), eq(products.categoryId, categoryId)));
    const categoryProductIds = new Set(categoryProducts.map((p) => p.id));

    let catValDec = dec(0);
    for (const item of stockBalances.items) {
      if (categoryProductIds.has(item.productId)) {
        catValDec = catValDec.plus(dec(item.totalValuation));
      }
    }
    totalInventoryValuation = money(catValDec);
    shortageItems = reorderAlerts.filter((a) => categoryProductIds.has(a.productId));
  }

  const summary: AnalyticsSummary = {
    totalProcurementSpend: money(totalSpendDec),
    monthlyPurchasingTotal: money(monthlySpendDec),
    pendingRequisitions,
    approvedRequisitions,
    activePurchaseOrders,
    pendingDeliveries,
    totalInventoryValuation,
    stockShortageCount: shortageItems.length,
    budgetAllocated: money(totalAllocatedDec),
    budgetReserved: money(totalReservedDec),
    budgetSpent: money(totalSpentDec),
    budgetUtilizationPct: calcUtilizationPct(
      totalAllocatedDec,
      totalReservedDec,
      totalSpentDec
    ),
  };

  return {
    currency,
    fiscalYears,
    appliedFilters: {
      startDate,
      endDate,
      departmentId: effectiveDepartmentId ?? null,
      supplierId,
      categoryId,
      fiscalYear,
    },
    summary,
    monthlyTrends,
    departmentSpend,
    supplierPerformance,
    inventoryHealth: {
      totalValuation: totalInventoryValuation,
      shortageItems,
    },
    recentDiscrepancies,
  };
}
