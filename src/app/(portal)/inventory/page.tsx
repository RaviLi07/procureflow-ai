"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowLeftRight,
  Boxes,
  Building2,
  ClipboardList,
  Layers,
  PackagePlus,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Warehouse as WarehouseIcon,
} from "lucide-react";
import {
  apiFetch,
  apiFetchWithMeta,
  ApiClientError,
  extractCollection,
} from "@/lib/api-client";
import { STOCK_MOVEMENT_TYPES } from "@/lib/contracts/enums";
import { hasPermission } from "@/lib/contracts/rbac";
import { formatCompactCurrency, formatCompactNumber, formatCurrency, formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, Input, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { ErrorState, SuccessBanner } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

type InventoryTab = "balances" | "alerts" | "ledger" | "catalog";

interface StockBalanceRow {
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

interface StockBalancesPayload {
  items: StockBalanceRow[];
  summary: {
    totalQuantity: string;
    totalValuation: string;
    distinctProducts: number;
    distinctWarehouses: number;
    rowCount: number;
  };
}

interface ReorderAlertRow {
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

interface StockLedgerRow {
  id: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  productId: string;
  productSku: string;
  productName: string;
  unitOfMeasure: string;
  movementType: string;
  quantityDelta: string;
  unitCost: string;
  totalValueDelta: string;
  balanceAfter: string;
  batchNumber: string | null;
  referenceType: string;
  referenceId: string;
  reason: string | null;
  createdBy: string;
  createdByName: string | null;
  createdAt: string;
}

interface WarehouseRow {
  id: string;
  code: string;
  name: string;
  address: Record<string, string>;
  isActive: boolean;
  createdAt: string;
}

interface ProductRow {
  id: string;
  sku: string;
  name: string;
  description: string | null;
  categoryId: string;
  categoryName: string | null;
  unitOfMeasure: string;
  hsnSacCode: string | null;
  defaultTaxRate: string;
  standardUnitCost: string;
  reorderLevel: string;
  reorderQuantity: string;
  isBatchTracked: boolean;
  isActive: boolean;
}

interface CategoryRow {
  id: string;
  code: string;
  name: string;
}

function num(v: string | number | null | undefined): number {
  const n = typeof v === "string" ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function movementVariant(type: string): BadgeVariant {
  switch (type) {
    case "GRN_RECEIPT":
      return "success";
    case "TRANSFER_IN":
      return "info";
    case "TRANSFER_OUT":
      return "purple";
    case "ADJUSTMENT_IN":
      return "success";
    case "ADJUSTMENT_OUT":
    case "ISSUE":
      return "warning";
    default:
      return "neutral";
  }
}

function severityBadge(severity: ReorderAlertRow["severity"]): {
  variant: BadgeVariant;
  label: string;
} {
  switch (severity) {
    case "OUT_OF_STOCK":
      return { variant: "danger", label: "Out of Stock" };
    case "BELOW_REORDER":
      return { variant: "warning", label: "Below Reorder" };
    case "AT_REORDER":
      return { variant: "info", label: "At Reorder Level" };
  }
}

export default function InventoryPage() {
  const { user } = useSession();
  const canRead = hasPermission(user.role, "inventory:read");
  const canManage = hasPermission(user.role, "inventory:manage");

  const [activeTab, setActiveTab] = React.useState<InventoryTab>("balances");
  const [banner, setBanner] = React.useState<string | null>(null);
  const [pageError, setPageError] = React.useState<string | null>(null);

  // Reference master data
  const [warehousesList, setWarehousesList] = React.useState<WarehouseRow[]>([]);
  const [productsList, setProductsList] = React.useState<ProductRow[]>([]);
  const [categoriesList, setCategoriesList] = React.useState<CategoryRow[]>([]);

  // Balances state
  const [balances, setBalances] = React.useState<StockBalanceRow[]>([]);
  const [balanceSummary, setBalanceSummary] = React.useState<StockBalancesPayload["summary"]>({
    totalQuantity: "0.0000",
    totalValuation: "0.0000",
    distinctProducts: 0,
    distinctWarehouses: 0,
    rowCount: 0,
  });
  const [balancesLoading, setBalancesLoading] = React.useState(true);
  const [balancesError, setBalancesError] = React.useState<string | null>(null);
  const [balanceSearch, setBalanceSearch] = React.useState("");
  const [balanceWhFilter, setBalanceWhFilter] = React.useState("");
  const [balanceProdFilter, setBalanceProdFilter] = React.useState("");
  const [showZeroBalances, setShowZeroBalances] = React.useState(false);

  // Reorder alerts state
  const [alerts, setAlerts] = React.useState<ReorderAlertRow[]>([]);
  const [alertsLoading, setAlertsLoading] = React.useState(true);
  const [alertsError, setAlertsError] = React.useState<string | null>(null);
  const [alertSearch, setAlertSearch] = React.useState("");
  const [alertSeverityFilter, setAlertSeverityFilter] = React.useState("");

  // Ledger state
  const [ledger, setLedger] = React.useState<StockLedgerRow[]>([]);
  const [ledgerLoading, setLedgerLoading] = React.useState(false);
  const [ledgerError, setLedgerError] = React.useState<string | null>(null);
  const [ledgerSearch, setLedgerSearch] = React.useState("");
  const [ledgerWhFilter, setLedgerWhFilter] = React.useState("");
  const [ledgerProdFilter, setLedgerProdFilter] = React.useState("");
  const [ledgerTypeFilter, setLedgerTypeFilter] = React.useState("");
  const [ledgerPage, setLedgerPage] = React.useState(1);
  const [ledgerTotal, setLedgerTotal] = React.useState(0);
  const ledgerPageSize = 15;

  // Transfer modal state
  const [transferOpen, setTransferOpen] = React.useState(false);
  const [transferSourceWh, setTransferSourceWh] = React.useState("");
  const [transferDestWh, setTransferDestWh] = React.useState("");
  const [transferProductId, setTransferProductId] = React.useState("");
  const [transferBatch, setTransferBatch] = React.useState("");
  const [transferQty, setTransferQty] = React.useState("");
  const [transferReason, setTransferReason] = React.useState("");
  const [transferSubmitting, setTransferSubmitting] = React.useState(false);
  const [transferError, setTransferError] = React.useState<string | null>(null);

  // Adjustment modal state
  const [adjustOpen, setAdjustOpen] = React.useState(false);
  const [adjustWh, setAdjustWh] = React.useState("");
  const [adjustProductId, setAdjustProductId] = React.useState("");
  const [adjustType, setAdjustType] = React.useState<"ADJUSTMENT_IN" | "ADJUSTMENT_OUT">(
    "ADJUSTMENT_IN"
  );
  const [adjustQty, setAdjustQty] = React.useState("");
  const [adjustUnitCost, setAdjustUnitCost] = React.useState("");
  const [adjustBatch, setAdjustBatch] = React.useState("");
  const [adjustReason, setAdjustReason] = React.useState("");
  const [adjustSubmitting, setAdjustSubmitting] = React.useState(false);
  const [adjustError, setAdjustError] = React.useState<string | null>(null);

  // Add Warehouse modal state
  const [whModalOpen, setWhModalOpen] = React.useState(false);
  const [whCode, setWhCode] = React.useState("");
  const [whName, setWhName] = React.useState("");
  const [whCity, setWhCity] = React.useState("");
  const [whState, setWhState] = React.useState("");
  const [whPin, setWhPin] = React.useState("");
  const [whSubmitting, setWhSubmitting] = React.useState(false);
  const [whError, setWhError] = React.useState<string | null>(null);

  // Add Product modal state
  const [prodModalOpen, setProdModalOpen] = React.useState(false);
  const [prodSku, setProdSku] = React.useState("");
  const [prodName, setProdName] = React.useState("");
  const [prodCategoryId, setProdCategoryId] = React.useState("");
  const [prodUom, setProdUom] = React.useState("UNIT");
  const [prodHsn, setProdHsn] = React.useState("");
  const [prodTaxRate, setProdTaxRate] = React.useState("18");
  const [prodUnitCost, setProdUnitCost] = React.useState("0");
  const [prodReorderLevel, setProdReorderLevel] = React.useState("10");
  const [prodReorderQty, setProdReorderQty] = React.useState("25");
  const [prodBatchTracked, setProdBatchTracked] = React.useState(false);
  const [prodDesc, setProdDesc] = React.useState("");
  const [prodSubmitting, setProdSubmitting] = React.useState(false);
  const [prodError, setProdError] = React.useState<string | null>(null);

  const loadMasterData = React.useCallback(async () => {
    try {
      const [whRes, prodRes, catRes] = await Promise.all([
        apiFetch<WarehouseRow[]>("/api/v1/warehouses"),
        apiFetch<ProductRow[]>("/api/v1/products"),
        apiFetch<CategoryRow[]>("/api/v1/categories"),
      ]);
      const whRows = extractCollection<WarehouseRow>(whRes);
      const prodRows = extractCollection<ProductRow>(prodRes);
      const catRows = extractCollection<CategoryRow>(catRes);
      setWarehousesList(whRows);
      setProductsList(prodRows);
      setCategoriesList(catRows);
    } catch (err) {
      setPageError(err instanceof Error ? err.message : "Failed to load master data.");
    }
  }, []);

  const loadBalances = React.useCallback(async () => {
    setBalancesLoading(true);
    setBalancesError(null);
    try {
      const params = new URLSearchParams();
      params.set("includeZero", showZeroBalances ? "true" : "false");
      if (balanceSearch.trim()) params.set("search", balanceSearch.trim());
      if (balanceWhFilter) params.set("warehouseId", balanceWhFilter);
      if (balanceProdFilter) params.set("productId", balanceProdFilter);

      const res = await apiFetch<StockBalancesPayload>(
        `/api/v1/inventory/balances?${params.toString()}`
      );
      setBalances(extractCollection<StockBalanceRow>(res));
      if (res && typeof res === "object" && "summary" in res && res.summary) {
        setBalanceSummary(res.summary);
      }
    } catch (err) {
      setBalancesError(
        err instanceof ApiClientError ? err.message : "Failed to load stock balances."
      );
    } finally {
      setBalancesLoading(false);
    }
  }, [balanceProdFilter, balanceSearch, balanceWhFilter, showZeroBalances]);

  const loadAlerts = React.useCallback(async () => {
    setAlertsLoading(true);
    setAlertsError(null);
    try {
      const params = new URLSearchParams();
      if (alertSearch.trim()) params.set("search", alertSearch.trim());
      if (alertSeverityFilter) params.set("severity", alertSeverityFilter);
      const qs = params.toString();
      const res = await apiFetch<ReorderAlertRow[]>(
        `/api/v1/inventory/reorder-alerts${qs ? `?${qs}` : ""}`
      );
      setAlerts(extractCollection<ReorderAlertRow>(res));
    } catch (err) {
      setAlertsError(
        err instanceof ApiClientError ? err.message : "Failed to load reorder alerts."
      );
    } finally {
      setAlertsLoading(false);
    }
  }, [alertSearch, alertSeverityFilter]);

  const loadLedger = React.useCallback(async () => {
    setLedgerLoading(true);
    setLedgerError(null);
    try {
      const params = new URLSearchParams({
        page: String(ledgerPage),
        pageSize: String(ledgerPageSize),
      });
      if (ledgerSearch.trim()) params.set("search", ledgerSearch.trim());
      if (ledgerWhFilter) params.set("warehouseId", ledgerWhFilter);
      if (ledgerProdFilter) params.set("productId", ledgerProdFilter);
      if (ledgerTypeFilter) params.set("movementType", ledgerTypeFilter);

      const res = await apiFetchWithMeta<StockLedgerRow[]>(
        `/api/v1/inventory/ledger?${params.toString()}`
      );
      setLedger(extractCollection<StockLedgerRow>(res.data));
      setLedgerTotal(res.meta.pagination?.total ?? 0);
    } catch (err) {
      setLedgerError(
        err instanceof ApiClientError ? err.message : "Failed to load stock ledger."
      );
    } finally {
      setLedgerLoading(false);
    }
  }, [ledgerPage, ledgerProdFilter, ledgerSearch, ledgerTypeFilter, ledgerWhFilter]);

  React.useEffect(() => {
    if (!canRead) {
      setBalancesLoading(false);
      setAlertsLoading(false);
      setLedgerLoading(false);
      return;
    }
    loadMasterData();
  }, [canRead, loadMasterData]);

  React.useEffect(() => {
    if (!canRead) return;
    loadBalances();
  }, [canRead, loadBalances]);

  React.useEffect(() => {
    if (!canRead) return;
    loadAlerts();
  }, [canRead, loadAlerts]);

  React.useEffect(() => {
    if (!canRead || activeTab !== "ledger") return;
    loadLedger();
  }, [canRead, activeTab, loadLedger]);

  const refreshAll = React.useCallback(async () => {
    await Promise.all([loadMasterData(), loadBalances(), loadAlerts()]);
    if (activeTab === "ledger") {
      await loadLedger();
    }
  }, [activeTab, loadAlerts, loadBalances, loadLedger, loadMasterData]);

  const openTransferWithPreset = (row?: StockBalanceRow) => {
    setTransferError(null);
    setTransferSourceWh(row?.warehouseId ?? warehousesList[0]?.id ?? "");
    const altWh = warehousesList.find((w) => w.id !== (row?.warehouseId ?? warehousesList[0]?.id));
    setTransferDestWh(altWh?.id ?? "");
    setTransferProductId(row?.productId ?? productsList[0]?.id ?? "");
    setTransferBatch(row?.batchNumber ?? "");
    setTransferQty("");
    setTransferReason("");
    setTransferOpen(true);
  };

  const openAdjustWithPreset = (
    row?: StockBalanceRow,
    defaultType: "ADJUSTMENT_IN" | "ADJUSTMENT_OUT" = "ADJUSTMENT_IN"
  ) => {
    setAdjustError(null);
    setAdjustWh(row?.warehouseId ?? warehousesList[0]?.id ?? "");
    setAdjustProductId(row?.productId ?? productsList[0]?.id ?? "");
    setAdjustType(defaultType);
    setAdjustBatch(row?.batchNumber ?? "");
    setAdjustQty("");
    setAdjustUnitCost(row?.unitCost ?? "");
    setAdjustReason("");
    setAdjustOpen(true);
  };

  const handleTransferSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setTransferError(null);
    setTransferSubmitting(true);
    try {
      await apiFetch("/api/v1/inventory/transfers", {
        method: "POST",
        json: {
          sourceWarehouseId: transferSourceWh,
          destinationWarehouseId: transferDestWh,
          productId: transferProductId,
          quantity: Number(transferQty),
          batchNumber: transferBatch.trim() || null,
          reason: transferReason.trim() || null,
        },
      });
      setTransferOpen(false);
      setBanner("Stock transferred atomically across warehouses and recorded in the ledger.");
      await refreshAll();
    } catch (err) {
      setTransferError(err instanceof Error ? err.message : "Transfer failed.");
    } finally {
      setTransferSubmitting(false);
    }
  };

  const handleAdjustSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAdjustError(null);
    setAdjustSubmitting(true);
    try {
      await apiFetch("/api/v1/inventory/adjustments", {
        method: "POST",
        json: {
          warehouseId: adjustWh,
          productId: adjustProductId,
          adjustmentType: adjustType,
          quantity: Number(adjustQty),
          unitCost: adjustUnitCost.trim() ? Number(adjustUnitCost) : null,
          batchNumber: adjustBatch.trim() || null,
          reason: adjustReason.trim(),
        },
      });
      setAdjustOpen(false);
      setBanner("Stock adjustment appended to the immutable ledger with audit trail.");
      await refreshAll();
    } catch (err) {
      setAdjustError(err instanceof Error ? err.message : "Adjustment failed.");
    } finally {
      setAdjustSubmitting(false);
    }
  };

  const handleCreateWarehouse = async (e: React.FormEvent) => {
    e.preventDefault();
    setWhError(null);
    setWhSubmitting(true);
    try {
      await apiFetch("/api/v1/warehouses", {
        method: "POST",
        json: {
          code: whCode.trim(),
          name: whName.trim(),
          address: {
            ...(whCity.trim() ? { city: whCity.trim() } : {}),
            ...(whState.trim() ? { state: whState.trim() } : {}),
            ...(whPin.trim() ? { pin: whPin.trim() } : {}),
            country: "India",
          },
        },
      });
      setWhModalOpen(false);
      setWhCode("");
      setWhName("");
      setWhCity("");
      setWhState("");
      setWhPin("");
      setBanner("Warehouse created successfully.");
      await loadMasterData();
    } catch (err) {
      setWhError(err instanceof Error ? err.message : "Failed to create warehouse.");
    } finally {
      setWhSubmitting(false);
    }
  };

  const handleCreateProduct = async (e: React.FormEvent) => {
    e.preventDefault();
    setProdError(null);
    setProdSubmitting(true);
    try {
      await apiFetch("/api/v1/products", {
        method: "POST",
        json: {
          sku: prodSku.trim(),
          name: prodName.trim(),
          description: prodDesc.trim() || undefined,
          categoryId: prodCategoryId,
          unitOfMeasure: prodUom.trim(),
          hsnSacCode: prodHsn.trim() || undefined,
          defaultTaxRate: prodTaxRate || "18",
          standardUnitCost: prodUnitCost || "0",
          reorderLevel: prodReorderLevel || "0",
          reorderQuantity: prodReorderQty || "0",
          isBatchTracked: prodBatchTracked,
        },
      });
      setProdModalOpen(false);
      setProdSku("");
      setProdName("");
      setProdDesc("");
      setProdHsn("");
      setProdBatchTracked(false);
      setBanner("Product added to catalog successfully.");
      await Promise.all([loadMasterData(), loadAlerts()]);
    } catch (err) {
      setProdError(err instanceof Error ? err.message : "Failed to create product.");
    } finally {
      setProdSubmitting(false);
    }
  };

  if (!canRead) {
    return (
      <ErrorState
        title="Access restricted"
        message="You do not have permission to view warehouse inventory."
      />
    );
  }

  const warehouseOptions = warehousesList.map((w) => ({
    label: `${w.code} — ${w.name}`,
    value: w.id,
  }));
  const productOptions = productsList.map((p) => ({
    label: `${p.sku} — ${p.name}`,
    value: p.id,
  }));
  const categoryOptions = categoriesList.map((c) => ({
    label: `${c.code} — ${c.name}`,
    value: c.id,
  }));

  const balanceColumns: DataTableColumn<StockBalanceRow>[] = [
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => (
        <div>
          <div className="font-medium text-[var(--text)]">{row.warehouseCode}</div>
          <div className="text-xs text-[var(--text-muted)]">{row.warehouseName}</div>
        </div>
      ),
    },
    {
      key: "product",
      header: "Product",
      render: (row) => (
        <div>
          <div className="flex items-center gap-2 font-medium text-[var(--text)]">
            <span>{row.productName}</span>
            {row.isBatchTracked ? <Badge variant="purple">Batch</Badge> : null}
          </div>
          <div className="text-xs text-[var(--text-muted)]">
            {row.productSku}
            {row.categoryName ? ` · ${row.categoryName}` : ""}
          </div>
        </div>
      ),
    },
    {
      key: "batchNumber",
      header: "Batch / Lot",
      render: (row) =>
        row.batchNumber ? (
          <Badge variant="info">{row.batchNumber}</Badge>
        ) : (
          <span className="text-xs text-[var(--text-subtle)]">—</span>
        ),
    },
    {
      key: "quantityOnHand",
      header: "On-Hand Qty",
      align: "right",
      render: (row) => (
        <span className="font-semibold tabular-nums text-[var(--text)]">
          {num(row.quantityOnHand).toLocaleString("en-IN", { maximumFractionDigits: 2 })}{" "}
          <span className="text-xs font-normal text-[var(--text-muted)]">
            {row.unitOfMeasure}
          </span>
        </span>
      ),
    },
    {
      key: "unitCost",
      header: "Avg Unit Cost",
      align: "right",
      render: (row) => (
        <span className="tabular-nums text-[var(--text-muted)]">
          {formatCurrency(row.unitCost)}
        </span>
      ),
    },
    {
      key: "totalValuation",
      header: "Valuation",
      align: "right",
      render: (row) => (
        <span className="font-semibold tabular-nums text-[var(--text)]">
          {formatCurrency(row.totalValuation)}
        </span>
      ),
    },
    {
      key: "lastMovementAt",
      header: "Last Movement",
      render: (row) => (
        <span className="text-xs text-[var(--text-muted)]">
          {formatDateTime(row.lastMovementAt)}
        </span>
      ),
    },
    ...(canManage
      ? [
          {
            key: "actions",
            header: "Actions",
            align: "right" as const,
            render: (row: StockBalanceRow) => (
              <div className="flex justify-end gap-1.5">
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => openTransferWithPreset(row)}
                  disabled={num(row.quantityOnHand) <= 0 || warehousesList.length < 2}
                >
                  Transfer
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => openAdjustWithPreset(row, "ADJUSTMENT_OUT")}
                >
                  Adjust
                </Button>
              </div>
            ),
          },
        ]
      : []),
  ];

  const alertColumns: DataTableColumn<ReorderAlertRow>[] = [
    {
      key: "product",
      header: "Product",
      render: (row) => (
        <div>
          <div className="font-medium text-[var(--text)]">{row.name}</div>
          <div className="text-xs text-[var(--text-muted)]">
            {row.sku}
            {row.categoryName ? ` · ${row.categoryName}` : ""}
          </div>
        </div>
      ),
    },
    {
      key: "severity",
      header: "Severity",
      render: (row) => {
        const badge = severityBadge(row.severity);
        return <Badge variant={badge.variant}>{badge.label}</Badge>;
      },
    },
    {
      key: "totalOnHand",
      header: "Total On-Hand",
      align: "right",
      render: (row) => (
        <span className="font-semibold tabular-nums text-[var(--text)]">
          {num(row.totalOnHand).toLocaleString("en-IN", { maximumFractionDigits: 2 })}{" "}
          <span className="text-xs font-normal text-[var(--text-muted)]">
            {row.unitOfMeasure}
          </span>
        </span>
      ),
    },
    {
      key: "reorderLevel",
      header: "Reorder Level",
      align: "right",
      render: (row) => (
        <span className="tabular-nums text-[var(--text-muted)]">
          {num(row.reorderLevel).toLocaleString("en-IN", { maximumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      key: "shortageQuantity",
      header: "Shortage",
      align: "right",
      render: (row) => (
        <span className="font-medium tabular-nums text-[var(--danger)]">
          {num(row.shortageQuantity).toLocaleString("en-IN", { maximumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      key: "suggestedOrderQuantity",
      header: "Suggested Reorder",
      align: "right",
      render: (row) => (
        <span className="font-semibold tabular-nums text-[var(--text)]">
          {num(row.suggestedOrderQuantity).toLocaleString("en-IN", {
            maximumFractionDigits: 2,
          })}{" "}
          {row.unitOfMeasure}
        </span>
      ),
    },
    {
      key: "estimatedRestockCost",
      header: "Est. Cost",
      align: "right",
      render: (row) => (
        <span className="tabular-nums text-[var(--text)]">
          {formatCurrency(row.estimatedRestockCost)}
        </span>
      ),
    },
    {
      key: "action",
      header: "Action",
      align: "right",
      render: () => (
        <Link href="/requisitions">
          <Button size="sm" variant="outline">
            Raise PR
          </Button>
        </Link>
      ),
    },
  ];

  const ledgerColumns: DataTableColumn<StockLedgerRow>[] = [
    {
      key: "createdAt",
      header: "Timestamp",
      render: (row) => (
        <span className="text-xs tabular-nums text-[var(--text-muted)]">
          {formatDateTime(row.createdAt)}
        </span>
      ),
    },
    {
      key: "movementType",
      header: "Type",
      render: (row) => (
        <Badge variant={movementVariant(row.movementType)}>
          {row.movementType.replace(/_/g, " ")}
        </Badge>
      ),
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => (
        <div>
          <div className="font-medium text-[var(--text)]">{row.warehouseCode}</div>
          <div className="text-xs text-[var(--text-muted)]">{row.warehouseName}</div>
        </div>
      ),
    },
    {
      key: "product",
      header: "Product",
      render: (row) => (
        <div>
          <div className="font-medium text-[var(--text)]">{row.productSku}</div>
          <div className="text-xs text-[var(--text-muted)]">{row.productName}</div>
        </div>
      ),
    },
    {
      key: "batchNumber",
      header: "Batch",
      render: (row) =>
        row.batchNumber ? (
          <Badge variant="info">{row.batchNumber}</Badge>
        ) : (
          <span className="text-xs text-[var(--text-subtle)]">—</span>
        ),
    },
    {
      key: "quantityDelta",
      header: "Qty Delta",
      align: "right",
      render: (row) => {
        const val = num(row.quantityDelta);
        return (
          <span
            className={
              val >= 0
                ? "font-semibold tabular-nums text-emerald-600 dark:text-emerald-400"
                : "font-semibold tabular-nums text-red-600 dark:text-red-400"
            }
          >
            {val > 0 ? `+${val}` : val} {row.unitOfMeasure}
          </span>
        );
      },
    },
    {
      key: "balanceAfter",
      header: "Balance After",
      align: "right",
      render: (row) => (
        <span className="font-medium tabular-nums text-[var(--text)]">
          {num(row.balanceAfter).toLocaleString("en-IN", { maximumFractionDigits: 2 })}
        </span>
      ),
    },
    {
      key: "totalValueDelta",
      header: "Value Delta",
      align: "right",
      render: (row) => (
        <span className="tabular-nums text-[var(--text-muted)]">
          {formatCurrency(row.totalValueDelta)}
        </span>
      ),
    },
    {
      key: "reason",
      header: "Reference / Reason",
      render: (row) => (
        <div className="max-w-xs">
          <div className="text-xs font-medium text-[var(--text)]">{row.referenceType}</div>
          <div className="truncate text-xs text-[var(--text-muted)]" title={row.reason ?? ""}>
            {row.reason || "—"}
          </div>
          {row.createdByName ? (
            <div className="text-[11px] text-[var(--text-subtle)]">by {row.createdByName}</div>
          ) : null}
        </div>
      ),
    },
  ];

  const warehouseColumns: DataTableColumn<WarehouseRow>[] = [
    {
      key: "code",
      header: "Code",
      render: (w) => <span className="font-semibold text-[var(--text)]">{w.code}</span>,
    },
    {
      key: "name",
      header: "Warehouse Name",
      render: (w) => <span className="text-[var(--text)]">{w.name}</span>,
    },
    {
      key: "location",
      header: "Location",
      render: (w) => {
        const parts = [w.address?.city, w.address?.state, w.address?.pin].filter(Boolean);
        return (
          <span className="text-xs text-[var(--text-muted)]">
            {parts.length > 0 ? parts.join(", ") : "—"}
          </span>
        );
      },
    },
    {
      key: "status",
      header: "Status",
      render: (w) => (
        <Badge variant={w.isActive ? "success" : "neutral"}>
          {w.isActive ? "Active" : "Inactive"}
        </Badge>
      ),
    },
  ];

  const productColumns: DataTableColumn<ProductRow>[] = [
    {
      key: "sku",
      header: "SKU",
      render: (p) => <span className="font-semibold text-[var(--text)]">{p.sku}</span>,
    },
    {
      key: "name",
      header: "Product Name",
      render: (p) => (
        <div>
          <div className="flex items-center gap-2 font-medium text-[var(--text)]">
            <span>{p.name}</span>
            {p.isBatchTracked ? <Badge variant="purple">Batch Tracked</Badge> : null}
          </div>
          <div className="text-xs text-[var(--text-muted)]">
            {p.categoryName || "Uncategorized"}
            {p.hsnSacCode ? ` · HSN ${p.hsnSacCode}` : ""}
          </div>
        </div>
      ),
    },
    {
      key: "uom",
      header: "UOM",
      render: (p) => <Badge variant="neutral">{p.unitOfMeasure}</Badge>,
    },
    {
      key: "standardUnitCost",
      header: "Std Cost",
      align: "right",
      render: (p) => (
        <span className="tabular-nums text-[var(--text)]">
          {formatCurrency(p.standardUnitCost)}
        </span>
      ),
    },
    {
      key: "reorder",
      header: "Reorder Level / Qty",
      align: "right",
      render: (p) => (
        <span className="text-xs tabular-nums text-[var(--text-muted)]">
          {num(p.reorderLevel)} / {num(p.reorderQuantity)}
        </span>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">
            Inventory & Warehouses
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Immutable append-only stock ledger, real-time valuation, batch tracking, and reorder
            alerts.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={refreshAll}
            leftIcon={<RefreshCw className="h-4 w-4" />}
          >
            Refresh
          </Button>
          {canManage ? (
            <>
              <Button
                variant="outline"
                size="sm"
                onClick={() => openTransferWithPreset()}
                disabled={warehousesList.length < 2 || productsList.length === 0}
                leftIcon={<ArrowLeftRight className="h-4 w-4" />}
              >
                Transfer Stock
              </Button>
              <Button
                variant="primary"
                size="sm"
                onClick={() => openAdjustWithPreset(undefined, "ADJUSTMENT_IN")}
                disabled={warehousesList.length === 0 || productsList.length === 0}
                leftIcon={<SlidersHorizontal className="h-4 w-4" />}
              >
                Adjust Stock
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}
      {pageError ? <ErrorState message={pageError} onRetry={refreshAll} /> : null}

      {/* KPI Summary Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Card>
          <CardContent className="flex items-center justify-between gap-3 py-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                Total Valuation
              </p>
              <p
                className="mt-1 truncate text-2xl font-bold tabular-nums text-[var(--text)]"
                title={formatCurrency(balanceSummary.totalValuation)}
              >
                {formatCompactCurrency(balanceSummary.totalValuation)}
              </p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-emerald-50 text-emerald-600 dark:bg-emerald-950/60 dark:text-emerald-400">
              <Boxes className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-center justify-between gap-3 py-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                Units On Hand
              </p>
              <p
                className="mt-1 truncate text-2xl font-bold tabular-nums text-[var(--text)]"
                title={num(balanceSummary.totalQuantity).toLocaleString("en-IN", {
                  maximumFractionDigits: 2,
                })}
              >
                {formatCompactNumber(balanceSummary.totalQuantity)}
              </p>
              <p className="truncate text-xs text-[var(--text-muted)]">
                Across {balanceSummary.distinctProducts} active SKUs
              </p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-sky-50 text-sky-600 dark:bg-sky-950/60 dark:text-sky-400">
              <Layers className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-center justify-between gap-3 py-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                Warehouses
              </p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-[var(--text)]">
                {warehousesList.length}
              </p>
              <p className="truncate text-xs text-[var(--text-muted)]">
                {balanceSummary.distinctWarehouses} holding stock
              </p>
            </div>
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-indigo-50 text-indigo-600 dark:bg-indigo-950/60 dark:text-indigo-400">
              <WarehouseIcon className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-center justify-between gap-3 py-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                Reorder Alerts
              </p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-[var(--text)]">
                {alerts.length}
              </p>
              <p className="truncate text-xs text-[var(--text-muted)]">
                {alerts.filter((a) => a.severity === "OUT_OF_STOCK").length} out of stock
              </p>
            </div>
            <div
              className={
                alerts.length > 0
                  ? "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-amber-50 text-amber-600 dark:bg-amber-950/60 dark:text-amber-400"
                  : "flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--text-muted)]"
              }
            >
              <AlertTriangle className="h-5 w-5" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[var(--border)] pb-3">
        <Button
          variant={activeTab === "balances" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setActiveTab("balances")}
          leftIcon={<Boxes className="h-4 w-4" />}
        >
          Stock Balances & Valuation
        </Button>
        <Button
          variant={activeTab === "alerts" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setActiveTab("alerts")}
          leftIcon={<AlertTriangle className="h-4 w-4" />}
        >
          Reorder Alerts ({alerts.length})
        </Button>
        <Button
          variant={activeTab === "ledger" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setActiveTab("ledger")}
          leftIcon={<ClipboardList className="h-4 w-4" />}
        >
          Stock Movement Ledger
        </Button>
        <Button
          variant={activeTab === "catalog" ? "primary" : "ghost"}
          size="sm"
          onClick={() => setActiveTab("catalog")}
          leftIcon={<Building2 className="h-4 w-4" />}
        >
          Warehouses & Products
        </Button>
      </div>

      {/* Tab 1: Stock Balances */}
      {activeTab === "balances" ? (
        <DataTable
          columns={balanceColumns}
          data={balances}
          keyExtractor={(r) => `${r.warehouseId}-${r.productId}-${r.batchNumber ?? "none"}`}
          loading={balancesLoading}
          error={balancesError}
          onRetry={loadBalances}
          searchValue={balanceSearch}
          onSearchChange={setBalanceSearch}
          searchPlaceholder="Search SKU, product, warehouse, or batch..."
          emptyTitle="No stock balances yet"
          emptyDescription="Stock increases automatically when Goods Receipt Notes (GRNs) are posted or via authorized stock adjustments."
          emptyAction={
            <Link href="/grns">
              <Button size="sm" variant="primary">
                Go to GRNs
              </Button>
            </Link>
          }
          filterSlot={
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={balanceWhFilter}
                onChange={(e) => setBalanceWhFilter(e.target.value)}
                options={warehouseOptions}
                placeholder="All Warehouses"
                className="w-48"
              />
              <Select
                value={balanceProdFilter}
                onChange={(e) => setBalanceProdFilter(e.target.value)}
                options={productOptions}
                placeholder="All Products"
                className="w-48"
              />
              <label className="flex cursor-pointer items-center gap-1.5 text-xs text-[var(--text-muted)]">
                <input
                  type="checkbox"
                  checked={showZeroBalances}
                  onChange={(e) => setShowZeroBalances(e.target.checked)}
                  className="h-3.5 w-3.5 rounded border-[var(--border-strong)]"
                />
                Show zero-balance rows
              </label>
            </div>
          }
        />
      ) : null}

      {/* Tab 2: Reorder Alerts */}
      {activeTab === "alerts" ? (
        <DataTable
          columns={alertColumns}
          data={alerts}
          keyExtractor={(r) => r.productId}
          loading={alertsLoading}
          error={alertsError}
          onRetry={loadAlerts}
          searchValue={alertSearch}
          onSearchChange={setAlertSearch}
          searchPlaceholder="Search SKU or product name..."
          emptyTitle="All stock levels healthy"
          emptyDescription="No active products are currently at or below their configured reorder levels."
          filterSlot={
            <Select
              value={alertSeverityFilter}
              onChange={(e) => setAlertSeverityFilter(e.target.value)}
              placeholder="All Severities"
              options={[
                { label: "Out of Stock", value: "OUT_OF_STOCK" },
                { label: "Below Reorder", value: "BELOW_REORDER" },
                { label: "At Reorder Level", value: "AT_REORDER" },
              ]}
              className="w-44"
            />
          }
        />
      ) : null}

      {/* Tab 3: Immutable Stock Movement Ledger */}
      {activeTab === "ledger" ? (
        <DataTable
          columns={ledgerColumns}
          data={ledger}
          keyExtractor={(r) => r.id}
          loading={ledgerLoading}
          error={ledgerError}
          onRetry={loadLedger}
          searchValue={ledgerSearch}
          onSearchChange={(v) => {
            setLedgerSearch(v);
            setLedgerPage(1);
          }}
          searchPlaceholder="Search SKU, batch, reference, reason..."
          emptyTitle="No ledger entries recorded"
          emptyDescription="Every posted GRN, warehouse transfer, and stock adjustment creates an immutable ledger entry here."
          filterSlot={
            <div className="flex flex-wrap items-center gap-2">
              <Select
                value={ledgerWhFilter}
                onChange={(e) => {
                  setLedgerWhFilter(e.target.value);
                  setLedgerPage(1);
                }}
                options={warehouseOptions}
                placeholder="All Warehouses"
                className="w-44"
              />
              <Select
                value={ledgerProdFilter}
                onChange={(e) => {
                  setLedgerProdFilter(e.target.value);
                  setLedgerPage(1);
                }}
                options={productOptions}
                placeholder="All Products"
                className="w-44"
              />
              <Select
                value={ledgerTypeFilter}
                onChange={(e) => {
                  setLedgerTypeFilter(e.target.value);
                  setLedgerPage(1);
                }}
                options={STOCK_MOVEMENT_TYPES.map((t) => ({
                  label: t.replace(/_/g, " "),
                  value: t,
                }))}
                placeholder="All Movement Types"
                className="w-44"
              />
            </div>
          }
          pagination={{
            page: ledgerPage,
            pageSize: ledgerPageSize,
            total: ledgerTotal,
            onPageChange: setLedgerPage,
          }}
        />
      ) : null}

      {/* Tab 4: Warehouses & Products Catalog */}
      {activeTab === "catalog" ? (
        <div className="space-y-6">
          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>Warehouses ({warehousesList.length})</CardTitle>
                <p className="text-xs text-[var(--text-muted)]">
                  Designated storage facilities and plant depots for receiving and transfers.
                </p>
              </div>
              {canManage ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setWhError(null);
                    setWhModalOpen(true);
                  }}
                  leftIcon={<Plus className="h-4 w-4" />}
                >
                  Add Warehouse
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="p-0">
              <DataTable
                columns={warehouseColumns}
                data={warehousesList}
                keyExtractor={(w) => w.id}
                emptyTitle="No warehouses configured"
                className="border-0 shadow-none rounded-none"
              />
            </CardContent>
          </Card>

          <Card>
            <CardHeader className="flex flex-row items-center justify-between space-y-0">
              <div>
                <CardTitle>Products Catalog ({productsList.length})</CardTitle>
                <p className="text-xs text-[var(--text-muted)]">
                  Master items with standard unit costs, batch-tracking flags, and reorder levels.
                </p>
              </div>
              {canManage ? (
                <Button
                  size="sm"
                  onClick={() => {
                    setProdError(null);
                    if (!prodCategoryId && categoriesList[0]) {
                      setProdCategoryId(categoriesList[0].id);
                    }
                    setProdModalOpen(true);
                  }}
                  leftIcon={<PackagePlus className="h-4 w-4" />}
                >
                  Add Product
                </Button>
              ) : null}
            </CardHeader>
            <CardContent className="p-0">
              <DataTable
                columns={productColumns}
                data={productsList}
                keyExtractor={(p) => p.id}
                emptyTitle="No products configured"
                className="border-0 shadow-none rounded-none"
              />
            </CardContent>
          </Card>
        </div>
      ) : null}

      {/* Modal: Transfer Stock */}
      <Modal
        open={transferOpen}
        onClose={() => setTransferOpen(false)}
        title="Transfer Stock Between Warehouses"
        description="Atomically records TRANSFER_OUT at source and TRANSFER_IN at destination inside one transaction."
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setTransferOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="transfer-stock-form"
              loading={transferSubmitting}
            >
              Execute Transfer
            </Button>
          </>
        }
      >
        <form id="transfer-stock-form" onSubmit={handleTransferSubmit} className="space-y-4">
          {transferError ? <ErrorState message={transferError} /> : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label="Source Warehouse" required>
              <Select
                value={transferSourceWh}
                onChange={(e) => setTransferSourceWh(e.target.value)}
                options={warehouseOptions}
                placeholder="Select source..."
                required
              />
            </FormField>
            <FormField label="Destination Warehouse" required>
              <Select
                value={transferDestWh}
                onChange={(e) => setTransferDestWh(e.target.value)}
                options={warehouseOptions}
                placeholder="Select destination..."
                required
              />
            </FormField>
          </div>
          <FormField label="Product" required>
            <Select
              value={transferProductId}
              onChange={(e) => setTransferProductId(e.target.value)}
              options={productOptions}
              placeholder="Select product..."
              required
            />
          </FormField>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label="Quantity" required>
              <Input
                type="number"
                step="0.0001"
                min="0.0001"
                value={transferQty}
                onChange={(e) => setTransferQty(e.target.value)}
                placeholder="e.g. 10"
                required
              />
            </FormField>
            <FormField
              label="Batch / Lot Number"
              hint="Leave blank for un-batched stock; must match source batch if batch-tracked."
            >
              <Input
                value={transferBatch}
                onChange={(e) => setTransferBatch(e.target.value)}
                placeholder="Optional batch #"
              />
            </FormField>
          </div>
          <FormField label="Transfer Notes / Reason">
            <Textarea
              value={transferReason}
              onChange={(e) => setTransferReason(e.target.value)}
              placeholder="e.g. Rebalancing assembly line stock to Pune depot"
            />
          </FormField>
        </form>
      </Modal>

      {/* Modal: Adjust Stock */}
      <Modal
        open={adjustOpen}
        onClose={() => setAdjustOpen(false)}
        title="Record Stock Adjustment"
        description="Appends an authorized ADJUSTMENT_IN or ADJUSTMENT_OUT entry to the immutable ledger."
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setAdjustOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="adjust-stock-form" loading={adjustSubmitting}>
              Post Adjustment
            </Button>
          </>
        }
      >
        <form id="adjust-stock-form" onSubmit={handleAdjustSubmit} className="space-y-4">
          {adjustError ? <ErrorState message={adjustError} /> : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label="Warehouse" required>
              <Select
                value={adjustWh}
                onChange={(e) => setAdjustWh(e.target.value)}
                options={warehouseOptions}
                placeholder="Select warehouse..."
                required
              />
            </FormField>
            <FormField label="Adjustment Type" required>
              <Select
                value={adjustType}
                onChange={(e) =>
                  setAdjustType(e.target.value as "ADJUSTMENT_IN" | "ADJUSTMENT_OUT")
                }
                options={[
                  { label: "Adjustment In (+)", value: "ADJUSTMENT_IN" },
                  { label: "Adjustment Out (-)", value: "ADJUSTMENT_OUT" },
                ]}
                required
              />
            </FormField>
          </div>
          <FormField label="Product" required>
            <Select
              value={adjustProductId}
              onChange={(e) => setAdjustProductId(e.target.value)}
              options={productOptions}
              placeholder="Select product..."
              required
            />
          </FormField>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Quantity" required>
              <Input
                type="number"
                step="0.0001"
                min="0.0001"
                value={adjustQty}
                onChange={(e) => setAdjustQty(e.target.value)}
                placeholder="e.g. 5"
                required
              />
            </FormField>
            <FormField label="Unit Cost (Optional)">
              <Input
                type="number"
                step="0.0001"
                min="0"
                value={adjustUnitCost}
                onChange={(e) => setAdjustUnitCost(e.target.value)}
                placeholder="Auto"
              />
            </FormField>
            <FormField label="Batch Number">
              <Input
                value={adjustBatch}
                onChange={(e) => setAdjustBatch(e.target.value)}
                placeholder="Optional"
              />
            </FormField>
          </div>
          <FormField
            label="Mandatory Reason"
            required
            hint="Audit log requires a clear justification (min 3 characters)."
          >
            <Textarea
              value={adjustReason}
              onChange={(e) => setAdjustReason(e.target.value)}
              placeholder="e.g. Cycle count reconciliation variance / Damaged in storage"
              required
            />
          </FormField>
        </form>
      </Modal>

      {/* Modal: Add Warehouse */}
      <Modal
        open={whModalOpen}
        onClose={() => setWhModalOpen(false)}
        title="Add Warehouse"
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setWhModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="add-warehouse-form" loading={whSubmitting}>
              Create Warehouse
            </Button>
          </>
        }
      >
        <form id="add-warehouse-form" onSubmit={handleCreateWarehouse} className="space-y-4">
          {whError ? <ErrorState message={whError} /> : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label="Warehouse Code" required>
              <Input
                value={whCode}
                onChange={(e) => setWhCode(e.target.value)}
                placeholder="e.g. WH-BLR-03"
                required
              />
            </FormField>
            <FormField label="Warehouse Name" required>
              <Input
                value={whName}
                onChange={(e) => setWhName(e.target.value)}
                placeholder="e.g. Bengaluru Regional Hub"
                required
              />
            </FormField>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="City">
              <Input
                value={whCity}
                onChange={(e) => setWhCity(e.target.value)}
                placeholder="Bengaluru"
              />
            </FormField>
            <FormField label="State">
              <Input
                value={whState}
                onChange={(e) => setWhState(e.target.value)}
                placeholder="Karnataka"
              />
            </FormField>
            <FormField label="PIN Code">
              <Input
                value={whPin}
                onChange={(e) => setWhPin(e.target.value)}
                placeholder="560001"
              />
            </FormField>
          </div>
        </form>
      </Modal>

      {/* Modal: Add Product */}
      <Modal
        open={prodModalOpen}
        onClose={() => setProdModalOpen(false)}
        title="Add Product to Catalog"
        size="lg"
        footer={
          <>
            <Button variant="outline" onClick={() => setProdModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" form="add-product-form" loading={prodSubmitting}>
              Create Product
            </Button>
          </>
        }
      >
        <form id="add-product-form" onSubmit={handleCreateProduct} className="space-y-4">
          {prodError ? <ErrorState message={prodError} /> : null}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <FormField label="SKU" required>
              <Input
                value={prodSku}
                onChange={(e) => setProdSku(e.target.value)}
                placeholder="e.g. ALP-VAL-004"
                required
              />
            </FormField>
            <FormField label="Product Name" required>
              <Input
                value={prodName}
                onChange={(e) => setProdName(e.target.value)}
                placeholder="e.g. Pneumatic Control Valve"
                required
              />
            </FormField>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Category" required>
              <Select
                value={prodCategoryId}
                onChange={(e) => setProdCategoryId(e.target.value)}
                options={categoryOptions}
                placeholder="Select category..."
                required
              />
            </FormField>
            <FormField label="Unit of Measure" required>
              <Input
                value={prodUom}
                onChange={(e) => setProdUom(e.target.value)}
                placeholder="UNIT / KG / BOX"
                required
              />
            </FormField>
            <FormField label="HSN / SAC Code">
              <Input
                value={prodHsn}
                onChange={(e) => setProdHsn(e.target.value)}
                placeholder="e.g. 8481"
              />
            </FormField>
          </div>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <FormField label="Standard Unit Cost" required>
              <Input
                type="number"
                step="0.01"
                min="0"
                value={prodUnitCost}
                onChange={(e) => setProdUnitCost(e.target.value)}
                required
              />
            </FormField>
            <FormField label="Default Tax %">
              <Input
                type="number"
                step="0.01"
                min="0"
                max="100"
                value={prodTaxRate}
                onChange={(e) => setProdTaxRate(e.target.value)}
              />
            </FormField>
            <FormField label="Reorder Level">
              <Input
                type="number"
                step="0.01"
                min="0"
                value={prodReorderLevel}
                onChange={(e) => setProdReorderLevel(e.target.value)}
              />
            </FormField>
            <FormField label="Reorder Qty">
              <Input
                type="number"
                step="0.01"
                min="0"
                value={prodReorderQty}
                onChange={(e) => setProdReorderQty(e.target.value)}
              />
            </FormField>
          </div>
          <FormField label="Description">
            <Textarea
              value={prodDesc}
              onChange={(e) => setProdDesc(e.target.value)}
              placeholder="Technical specification or notes..."
            />
          </FormField>
          <label className="flex cursor-pointer items-center gap-2 text-sm text-[var(--text)]">
            <input
              type="checkbox"
              checked={prodBatchTracked}
              onChange={(e) => setProdBatchTracked(e.target.checked)}
              className="h-4 w-4 rounded border-[var(--border-strong)]"
            />
            Enable batch / lot tracking for this product
          </label>
        </form>
      </Modal>
    </div>
  );
}
