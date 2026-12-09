"use client";

import * as React from "react";
import {
  AlertTriangle,
  BarChart3,
  Boxes,
  ClipboardCheck,
  Download,
  FileSpreadsheet,
  FileText,
  Filter,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  TrendingUp,
  Wallet,
} from "lucide-react";
import { apiFetch, ApiClientError, extractCollection } from "@/lib/api-client";
import { hasPermission } from "@/lib/contracts/rbac";
import { formatCompactCurrency, formatCurrency } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, type BadgeVariant } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

interface AnalyticsSummary {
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

interface MonthlyTrendRow {
  month: string;
  poSpend: string;
  invoiceSpend: string;
  orderCount: number;
}

interface DepartmentSpendRow {
  departmentId: string;
  departmentCode: string;
  departmentName: string;
  allocated: string;
  reserved: string;
  spent: string;
  utilizationPct: number;
  requisitionCount: number;
}

interface SupplierPerformanceRow {
  supplierId: string;
  supplierCode: string;
  legalName: string;
  performanceScore: string;
  onTimeDeliveryRate: string;
  qualityRating: string;
  poCount: number;
  totalSpend: string;
}

interface ShortageItemRow {
  productId: string;
  sku: string;
  name: string;
  categoryName: string | null;
  unitOfMeasure: string;
  totalOnHand: string;
  reorderLevel: string;
  reorderQuantity: string;
  shortageQuantity: string;
  suggestedOrderQuantity: string;
  standardUnitCost: string;
  estimatedRestockCost: string;
  severity: "OUT_OF_STOCK" | "BELOW_REORDER" | "AT_REORDER";
}

interface AnalyticsOverviewPayload {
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
    shortageItems: ShortageItemRow[];
  };
  recentDiscrepancies: number;
}

interface DepartmentOption {
  id: string;
  code: string;
  name: string;
}

interface SupplierOption {
  id: string;
  supplierCode: string;
  legalName: string;
}

interface CategoryOption {
  id: string;
  code: string;
  name: string;
}

function toNum(v: string | number | null | undefined): number {
  const n = typeof v === "string" ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function severityBadge(severity: ShortageItemRow["severity"]): {
  variant: BadgeVariant;
  label: string;
} {
  switch (severity) {
    case "OUT_OF_STOCK":
      return { variant: "danger", label: "Out of Stock" };
    case "BELOW_REORDER":
      return { variant: "warning", label: "Below Reorder" };
    case "AT_REORDER":
      return { variant: "info", label: "At Reorder" };
  }
}

function utilizationColorClass(pct: number): string {
  if (pct >= 90) return "bg-[var(--danger)]";
  if (pct >= 75) return "bg-[var(--warning)]";
  return "bg-[var(--success)]";
}

function formatMonthLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-");
  const monthIdx = Number(m) - 1;
  const names = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!Number.isInteger(monthIdx) || monthIdx < 0 || monthIdx > 11) return monthKey;
  return `${names[monthIdx]} ${y}`;
}

export default function AnalyticsPage() {
  const { user } = useSession();
  const canRead = hasPermission(user.role, "analytics:read");
  const canExport = hasPermission(user.role, "analytics:export");
  const isDeptScopedManager = user.role === "DEPARTMENT_MANAGER" && Boolean(user.departmentId);

  const [startDate, setStartDate] = React.useState("");
  const [endDate, setEndDate] = React.useState("");
  const [departmentId, setDepartmentId] = React.useState(
    isDeptScopedManager ? (user.departmentId ?? "") : ""
  );
  const [supplierId, setSupplierId] = React.useState("");
  const [categoryId, setCategoryId] = React.useState("");
  const [fiscalYear, setFiscalYear] = React.useState("");

  const [departments, setDepartments] = React.useState<DepartmentOption[]>([]);
  const [suppliers, setSuppliers] = React.useState<SupplierOption[]>([]);
  const [categories, setCategories] = React.useState<CategoryOption[]>([]);

  const [data, setData] = React.useState<AnalyticsOverviewPayload | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [exportingType, setExportingType] = React.useState<"excel" | "pdf" | null>(null);
  const [exportError, setExportError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (isDeptScopedManager && user.departmentId) {
      setDepartmentId(user.departmentId);
    }
  }, [isDeptScopedManager, user.departmentId]);

  const buildQueryString = React.useCallback(() => {
    const params = new URLSearchParams();
    if (startDate) params.set("startDate", startDate);
    if (endDate) params.set("endDate", endDate);
    if (departmentId) params.set("departmentId", departmentId);
    if (supplierId) params.set("supplierId", supplierId);
    if (categoryId) params.set("categoryId", categoryId);
    if (fiscalYear) params.set("fiscalYear", fiscalYear);
    return params.toString();
  }, [startDate, endDate, departmentId, supplierId, categoryId, fiscalYear]);

  // Load filter dropdown options once
  React.useEffect(() => {
    if (!canRead) return;
    let cancelled = false;

    async function loadFilterOptions() {
      const [deptRes, supRes, catRes] = await Promise.allSettled([
        apiFetch<unknown>("/api/v1/departments?pageSize=100"),
        apiFetch<unknown>("/api/v1/suppliers?pageSize=100"),
        apiFetch<unknown>("/api/v1/categories"),
      ]);
      if (cancelled) return;

      if (deptRes.status === "fulfilled") {
        setDepartments(extractCollection<DepartmentOption>(deptRes.value));
      }
      if (supRes.status === "fulfilled") {
        setSuppliers(extractCollection<SupplierOption>(supRes.value));
      }
      if (catRes.status === "fulfilled") {
        setCategories(extractCollection<CategoryOption>(catRes.value));
      }
    }

    void loadFilterOptions();
    return () => {
      cancelled = true;
    };
  }, [canRead]);

  const loadAnalytics = React.useCallback(async () => {
    if (!canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const qs = buildQueryString();
      const url = qs ? `/api/v1/analytics/overview?${qs}` : "/api/v1/analytics/overview";
      const result = await apiFetch<AnalyticsOverviewPayload>(url);
      setData(result);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load live procurement analytics."
      );
    } finally {
      setLoading(false);
    }
  }, [canRead, buildQueryString]);

  React.useEffect(() => {
    void loadAnalytics();
  }, [loadAnalytics]);

  function handleResetFilters() {
    setStartDate("");
    setEndDate("");
    setDepartmentId(isDeptScopedManager ? (user.departmentId ?? "") : "");
    setSupplierId("");
    setCategoryId("");
    setFiscalYear("");
  }

  async function handleExport(format: "excel" | "pdf") {
    if (!canExport) return;
    setExportingType(format);
    setExportError(null);
    try {
      const qs = buildQueryString();
      const endpoint =
        format === "excel"
          ? "/api/v1/analytics/export/excel"
          : "/api/v1/analytics/export/pdf";
      const url = qs ? `${endpoint}?${qs}` : endpoint;

      const response = await fetch(url, {
        method: "GET",
        credentials: "include",
      });

      if (!response.ok) {
        let message = `Export failed with status ${response.status}`;
        const ct = response.headers.get("content-type") ?? "";
        if (ct.includes("application/json")) {
          try {
            const errJson = (await response.json()) as {
              error?: { message?: string };
            };
            if (errJson?.error?.message) {
              message = errJson.error.message;
            }
          } catch {
            // fallback to default status message
          }
        }
        throw new Error(message);
      }

      const blob = await response.blob();
      const disposition = response.headers.get("content-disposition") ?? "";
      const filenameMatch = /filename="?([^";\n]+)"?/i.exec(disposition);
      const fallbackName = `procureflow-analytics.${format === "excel" ? "xlsx" : "pdf"}`;
      const filename = filenameMatch?.[1] ?? fallbackName;

      const objectUrl = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = objectUrl;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(objectUrl);
    } catch (err) {
      setExportError(
        err instanceof Error ? err.message : "Failed to generate export file."
      );
    } finally {
      setExportingType(null);
    }
  }

  if (!canRead) {
    return (
      <div className="space-y-6">
        <ErrorState
          title="Analytics access restricted"
          message="Your current role does not have permission to view procurement analytics."
        />
      </div>
    );
  }

  const currency = data?.currency ?? "INR";
  const summary = data?.summary;

  const maxMonthlySpend = React.useMemo(() => {
    if (!data?.monthlyTrends.length) return 1;
    let maxVal = 0;
    for (const row of data.monthlyTrends) {
      maxVal = Math.max(maxVal, toNum(row.poSpend), toNum(row.invoiceSpend));
    }
    return maxVal > 0 ? maxVal : 1;
  }, [data]);

  const supplierColumns: DataTableColumn<SupplierPerformanceRow>[] = [
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => (
        <div>
          <p className="font-medium text-[var(--text)]">{row.legalName}</p>
          <p className="font-mono text-xs text-[var(--text-muted)]">{row.supplierCode}</p>
        </div>
      ),
    },
    {
      key: "performanceScore",
      header: "Score",
      align: "right",
      render: (row) => {
        const score = toNum(row.performanceScore);
        return (
          <div className="inline-flex items-center gap-2">
            <div className="h-1.5 w-16 overflow-hidden rounded-full bg-[var(--surface-muted)]">
              <div
                className="h-full rounded-full bg-[var(--primary)]"
                style={{ width: `${Math.min(100, Math.max(0, score))}%` }}
              />
            </div>
            <span className="font-semibold tabular-nums">{score.toFixed(1)}</span>
          </div>
        );
      },
    },
    {
      key: "onTime",
      header: "On-Time %",
      align: "right",
      render: (row) => (
        <span className="tabular-nums">{toNum(row.onTimeDeliveryRate).toFixed(1)}%</span>
      ),
    },
    {
      key: "quality",
      header: "Quality %",
      align: "right",
      render: (row) => (
        <span className="tabular-nums">{toNum(row.qualityRating).toFixed(1)}%</span>
      ),
    },
    {
      key: "poCount",
      header: "POs",
      align: "right",
      render: (row) => <span className="tabular-nums">{row.poCount}</span>,
    },
    {
      key: "totalSpend",
      header: "Total Spend",
      align: "right",
      render: (row) => (
        <span className="font-semibold tabular-nums">
          {formatCurrency(row.totalSpend, currency)}
        </span>
      ),
    },
  ];

  const shortageColumns: DataTableColumn<ShortageItemRow>[] = [
    {
      key: "product",
      header: "Product",
      render: (row) => (
        <div>
          <p className="font-medium text-[var(--text)]">{row.name}</p>
          <p className="font-mono text-xs text-[var(--text-muted)]">
            {row.sku} {row.categoryName ? `· ${row.categoryName}` : ""}
          </p>
        </div>
      ),
    },
    {
      key: "onHand",
      header: "On Hand",
      align: "right",
      render: (row) => (
        <span className="tabular-nums">
          {toNum(row.totalOnHand).toFixed(2)} {row.unitOfMeasure}
        </span>
      ),
    },
    {
      key: "reorderLevel",
      header: "Reorder Lvl",
      align: "right",
      render: (row) => (
        <span className="tabular-nums">{toNum(row.reorderLevel).toFixed(2)}</span>
      ),
    },
    {
      key: "shortage",
      header: "Shortage",
      align: "right",
      render: (row) => (
        <span className="font-medium text-[var(--danger)] tabular-nums">
          {toNum(row.shortageQuantity).toFixed(2)}
        </span>
      ),
    },
    {
      key: "restockCost",
      header: "Est. Restock",
      align: "right",
      render: (row) => (
        <span className="tabular-nums">
          {formatCurrency(row.estimatedRestockCost, currency)}
        </span>
      ),
    },
    {
      key: "severity",
      header: "Severity",
      align: "right",
      render: (row) => {
        const badge = severityBadge(row.severity);
        return <Badge variant={badge.variant}>{badge.label}</Badge>;
      },
    },
  ];

  const fiscalYearOptions = React.useMemo(() => {
    const years = new Set<string>(data?.fiscalYears ?? []);
    if (fiscalYear) years.add(fiscalYear);
    return Array.from(years).map((fy) => ({ label: fy, value: fy }));
  }, [data?.fiscalYears, fiscalYear]);

  return (
    <div className="space-y-6">
      {/* Page Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <BarChart3 className="h-5 w-5 text-[var(--primary)]" aria-hidden="true" />
            <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">
              Management Analytics & Reporting
            </h1>
          </div>
          <p className="mt-1 text-sm text-[var(--text-muted)]">
            Live PostgreSQL procurement spend, budget utilization, supplier scorecards, and inventory health.
          </p>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
          <Button
            variant="outline"
            size="sm"
            className="whitespace-nowrap"
            onClick={() => void loadAnalytics()}
            loading={loading}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
          {canExport ? (
            <>
              <Button
                variant="outline"
                size="sm"
                className="whitespace-nowrap"
                onClick={() => void handleExport("excel")}
                loading={exportingType === "excel"}
                disabled={loading || exportingType !== null}
                leftIcon={<FileSpreadsheet className="h-3.5 w-3.5 text-emerald-600" />}
              >
                Export Excel (.xlsx)
              </Button>
              <Button
                variant="primary"
                size="sm"
                className="whitespace-nowrap"
                onClick={() => void handleExport("pdf")}
                loading={exportingType === "pdf"}
                disabled={loading || exportingType !== null}
                leftIcon={<Download className="h-3.5 w-3.5" />}
              >
                Export PDF
              </Button>
            </>
          ) : null}
        </div>
      </div>

      {exportError ? (
        <ErrorState
          title="Export failed"
          message={exportError}
          onRetry={() => setExportError(null)}
          retryLabel="Dismiss"
        />
      ) : null}

      {/* Filter Bar */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <Filter className="h-4 w-4 text-[var(--text-muted)]" aria-hidden="true" />
              <CardTitle className="text-sm">Analytics Filters</CardTitle>
            </div>
            <Button
              variant="ghost"
              size="sm"
              onClick={handleResetFilters}
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
            >
              Reset Filters
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6">
            <FormField label="Start Date" htmlFor="analytics-start-date">
              <Input
                id="analytics-start-date"
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </FormField>

            <FormField label="End Date" htmlFor="analytics-end-date">
              <Input
                id="analytics-end-date"
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </FormField>

            <FormField label="Department" htmlFor="analytics-department">
              <Select
                id="analytics-department"
                value={departmentId}
                disabled={isDeptScopedManager}
                onChange={(e) => setDepartmentId(e.target.value)}
                options={[
                  ...(isDeptScopedManager
                    ? []
                    : [{ label: "All Departments", value: "" }]),
                  ...departments.map((d) => ({
                    label: `${d.code} — ${d.name}`,
                    value: d.id,
                  })),
                ]}
              />
            </FormField>

            <FormField label="Supplier" htmlFor="analytics-supplier">
              <Select
                id="analytics-supplier"
                value={supplierId}
                onChange={(e) => setSupplierId(e.target.value)}
                options={[
                  { label: "All Suppliers", value: "" },
                  ...suppliers.map((s) => ({
                    label: `${s.supplierCode} — ${s.legalName}`,
                    value: s.id,
                  })),
                ]}
              />
            </FormField>

            <FormField label="Category" htmlFor="analytics-category">
              <Select
                id="analytics-category"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                options={[
                  { label: "All Categories", value: "" },
                  ...categories.map((c) => ({
                    label: `${c.code} — ${c.name}`,
                    value: c.id,
                  })),
                ]}
              />
            </FormField>

            <FormField label="Financial Year" htmlFor="analytics-fy">
              <Select
                id="analytics-fy"
                value={fiscalYear}
                onChange={(e) => setFiscalYear(e.target.value)}
                options={[
                  { label: "All Financial Years", value: "" },
                  ...fiscalYearOptions,
                ]}
              />
            </FormField>
          </div>
        </CardContent>
      </Card>

      {loading && !data ? (
        <Card>
          <CardContent>
            <LoadingState message="Aggregating live procurement metrics..." />
          </CardContent>
        </Card>
      ) : error ? (
        <ErrorState
          title="Analytics query failed"
          message={error}
          onRetry={() => void loadAnalytics()}
        />
      ) : data && summary ? (
        <>
          {/* Live KPI Cards */}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            <Card>
              <CardContent className="pt-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                      Total Procurement Spend
                    </p>
                    <p
                      className="mt-2 truncate text-2xl font-bold tracking-tight text-[var(--text)] tabular-nums"
                      title={formatCurrency(summary.totalProcurementSpend, currency)}
                    >
                      {formatCompactCurrency(summary.totalProcurementSpend, currency)}
                    </p>
                    <p
                      className="mt-1 text-xs leading-snug text-[var(--text-muted)] tabular-nums"
                      title={`Current month: ${formatCurrency(summary.monthlyPurchasingTotal, currency)}`}
                    >
                      Current month:{" "}
                      <span className="font-semibold text-[var(--text)]">
                        {formatCompactCurrency(summary.monthlyPurchasingTotal, currency)}
                      </span>
                    </p>
                  </div>
                  <div className="shrink-0 rounded-lg bg-[var(--primary-soft)] p-2.5 text-[var(--primary)]">
                    <TrendingUp className="h-5 w-5" aria-hidden="true" />
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                      Budget Utilization
                    </p>
                    <p className="mt-2 text-2xl font-bold tracking-tight text-[var(--text)] tabular-nums">
                      {summary.budgetUtilizationPct.toFixed(1)}%
                    </p>
                    <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                      <div
                        className={`h-full rounded-full transition-all ${utilizationColorClass(summary.budgetUtilizationPct)}`}
                        style={{
                          width: `${Math.min(100, Math.max(0, summary.budgetUtilizationPct))}%`,
                        }}
                      />
                    </div>
                    <p
                      className="mt-1.5 text-xs leading-snug text-[var(--text-muted)] tabular-nums"
                      title={`Spent ${formatCurrency(summary.budgetSpent, currency)} of ${formatCurrency(summary.budgetAllocated, currency)}`}
                    >
                      Spent {formatCompactCurrency(summary.budgetSpent, currency)} of{" "}
                      {formatCompactCurrency(summary.budgetAllocated, currency)}
                    </p>
                  </div>
                  <div className="shrink-0 rounded-lg bg-emerald-500/10 p-2.5 text-emerald-600 dark:text-emerald-400">
                    <Wallet className="h-5 w-5" aria-hidden="true" />
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                      Requisitions & Orders
                    </p>
                    <p className="mt-2 text-2xl font-bold tracking-tight text-[var(--text)] tabular-nums">
                      {summary.activePurchaseOrders}{" "}
                      <span className="text-sm font-medium text-[var(--text-muted)]">
                        Active POs
                      </span>
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-[var(--text-muted)] tabular-nums">
                      <span>{summary.pendingRequisitions} pending PRs</span>
                      <span>• {summary.approvedRequisitions} approved</span>
                      <span>• {summary.pendingDeliveries} awaiting delivery</span>
                    </div>
                  </div>
                  <div className="shrink-0 rounded-lg bg-indigo-500/10 p-2.5 text-indigo-600 dark:text-indigo-400">
                    <ClipboardCheck className="h-5 w-5" aria-hidden="true" />
                  </div>
                </div>
              </CardContent>
            </Card>

            <Card>
              <CardContent className="pt-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-xs font-medium uppercase tracking-wider text-[var(--text-muted)]">
                      Inventory & Risk Signals
                    </p>
                    <p
                      className="mt-2 truncate text-2xl font-bold tracking-tight text-[var(--text)] tabular-nums"
                      title={formatCurrency(summary.totalInventoryValuation, currency)}
                    >
                      {formatCompactCurrency(summary.totalInventoryValuation, currency)}
                    </p>
                    <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs">
                      <Badge variant={summary.stockShortageCount > 0 ? "warning" : "success"}>
                        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                        {summary.stockShortageCount} shortages
                      </Badge>
                      <Badge variant={data.recentDiscrepancies > 0 ? "danger" : "neutral"}>
                        <ShieldAlert className="h-3 w-3" aria-hidden="true" />
                        {data.recentDiscrepancies} invoice flags
                      </Badge>
                    </div>
                  </div>
                  <div className="shrink-0 rounded-lg bg-amber-500/10 p-2.5 text-amber-600 dark:text-amber-400">
                    <Boxes className="h-5 w-5" aria-hidden="true" />
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          {/* Monthly Spend Trends & Department Budget Utilization */}
          <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
            <Card className="lg:col-span-7">
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <CardTitle>Monthly Spend Trends</CardTitle>
                    <CardDescription>
                      Chronological comparison of committed PO spend vs invoiced spend
                    </CardDescription>
                  </div>
                  <div className="flex items-center gap-3 text-xs text-[var(--text-muted)]">
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-[var(--primary)]" />
                      PO Spend
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-2.5 w-2.5 rounded-xs bg-emerald-500" />
                      Invoice Spend
                    </span>
                  </div>
                </div>
              </CardHeader>
              <CardContent>
                {data.monthlyTrends.length === 0 ? (
                  <EmptyState
                    title="No monthly spend records"
                    description="No committed purchase orders or invoices match the active filters."
                  />
                ) : (
                  <div className="space-y-4">
                    <div className="flex h-56 items-end gap-3 overflow-x-auto rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/30 px-4 pb-3 pt-6">
                      {data.monthlyTrends.map((row) => {
                        const poVal = toNum(row.poSpend);
                        const invVal = toNum(row.invoiceSpend);
                        const poPct = Math.max(poVal > 0 ? 4 : 0, (poVal / maxMonthlySpend) * 100);
                        const invPct = Math.max(invVal > 0 ? 4 : 0, (invVal / maxMonthlySpend) * 100);
                        return (
                          <div
                            key={row.month}
                            className="flex min-w-[68px] flex-1 flex-col items-center gap-2"
                          >
                            <div className="flex h-36 w-full items-end justify-center gap-1.5">
                              <div
                                title={`PO Spend: ${formatCurrency(row.poSpend, currency)} (${row.orderCount} POs)`}
                                className="w-5 rounded-t-sm bg-[var(--primary)] transition-all hover:opacity-85"
                                style={{ height: `${poPct}%` }}
                              />
                              <div
                                title={`Invoice Spend: ${formatCurrency(row.invoiceSpend, currency)}`}
                                className="w-5 rounded-t-sm bg-emerald-500 transition-all hover:opacity-85"
                                style={{ height: `${invPct}%` }}
                              />
                            </div>
                            <div className="text-center">
                              <p className="text-[11px] font-semibold text-[var(--text)] whitespace-nowrap">
                                {formatMonthLabel(row.month)}
                              </p>
                              <p className="text-[10px] text-[var(--text-muted)] tabular-nums">
                                {row.orderCount} POs
                              </p>
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {data.monthlyTrends.slice(-4).map((row) => (
                        <div
                          key={`${row.month}-summary`}
                          className="flex items-center justify-between rounded-lg border border-[var(--border)] px-3 py-2 text-xs"
                        >
                          <span className="font-medium text-[var(--text)]">
                            {formatMonthLabel(row.month)}
                          </span>
                          <span className="text-[var(--text-muted)] tabular-nums">
                            PO {formatCurrency(row.poSpend, currency)} · Inv{" "}
                            {formatCurrency(row.invoiceSpend, currency)}
                          </span>
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="lg:col-span-5">
              <CardHeader>
                <CardTitle>Department Budget Utilization</CardTitle>
                <CardDescription>
                  Allocated vs reserved & spent funds by department
                </CardDescription>
              </CardHeader>
              <CardContent>
                {data.departmentSpend.length === 0 ? (
                  <EmptyState
                    title="No department budgets"
                    description="No departments or budget allocations match the active filters."
                  />
                ) : (
                  <div className="space-y-4">
                    {data.departmentSpend.map((dept) => {
                      const pct = Math.min(100, Math.max(0, dept.utilizationPct));
                      return (
                        <div key={dept.departmentId} className="space-y-1.5">
                          <div className="flex items-center justify-between gap-2 text-xs">
                            <div className="min-w-0">
                              <span className="font-semibold text-[var(--text)]">
                                {dept.departmentCode}
                              </span>{" "}
                              <span className="truncate text-[var(--text-muted)]">
                                · {dept.departmentName}
                              </span>
                            </div>
                            <span className="shrink-0 font-semibold text-[var(--text)] tabular-nums">
                              {dept.utilizationPct.toFixed(1)}%
                            </span>
                          </div>

                          <div className="h-2.5 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                            <div
                              className={`h-full rounded-full transition-all ${utilizationColorClass(dept.utilizationPct)}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>

                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
                            <span>
                              Spent: {formatCurrency(dept.spent, currency)} · Reserved:{" "}
                              {formatCurrency(dept.reserved, currency)}
                            </span>
                            <span>
                              Alloc: {formatCurrency(dept.allocated, currency)} ({dept.requisitionCount} PRs)
                            </span>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>

          {/* Supplier Performance & Stock Shortages Tables */}
          <div className="grid grid-cols-1 gap-6">
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-[var(--text)]">
                    Supplier Performance Scorecards
                  </h2>
                  <p className="text-xs text-[var(--text-muted)]">
                    Vendor ratings, delivery reliability, and scoped PO spend
                  </p>
                </div>
                <Badge variant="neutral" className="tabular-nums">
                  {data.supplierPerformance.length} suppliers
                </Badge>
              </div>
              <DataTable
                columns={supplierColumns}
                data={data.supplierPerformance}
                keyExtractor={(row) => row.supplierId}
                emptyTitle="No suppliers found"
                emptyDescription="No suppliers match the selected analytics filters."
              />
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <h2 className="text-base font-semibold text-[var(--text)]">
                    Inventory Health & Stock Shortages
                  </h2>
                  <p className="text-xs text-[var(--text-muted)]">
                    Active catalog items at or below configured reorder thresholds
                  </p>
                </div>
                <div className="flex items-center gap-2">
                  <Badge variant={summary.stockShortageCount > 0 ? "warning" : "success"}>
                    <FileText className="h-3 w-3" aria-hidden="true" />
                    {summary.stockShortageCount} alerts
                  </Badge>
                </div>
              </div>
              <DataTable
                columns={shortageColumns}
                data={data.inventoryHealth.shortageItems}
                keyExtractor={(row) => row.productId}
                emptyTitle="Healthy stock levels"
                emptyDescription="No active products are currently at or below their reorder level."
              />
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
