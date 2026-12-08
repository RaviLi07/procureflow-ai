"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowRight,
  BarChart3,
  Bot,
  Building2,
  CheckSquare,
  ClipboardList,
  FileSpreadsheet,
  FileText,
  Globe,
  PackageCheck,
  Receipt,
  RefreshCw,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Store,
  Users,
  Wallet,
  Warehouse,
} from "lucide-react";
import { apiFetch, ApiClientError, extractCollection } from "@/lib/api-client";
import { hasPermission, getRoleLabel, type PermissionKey } from "@/lib/contracts/rbac";
import { formatCompactCurrency, formatCurrency, formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";

interface DepartmentRecord {
  id: string;
  code: string;
  name: string;
  isActive?: boolean;
}

interface BudgetRecord {
  id: string;
  departmentId: string;
  departmentName?: string;
  departmentCode?: string;
  fiscalYear: string;
  allocatedAmount: string | number;
  reservedAmount: string | number;
  spentAmount: string | number;
}

interface AuditLogRecord {
  id: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  actorRole?: string | null;
  actorEmail?: string | null;
  createdAt: string;
}

interface WorkflowShortcut {
  title: string;
  description: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  permission: PermissionKey;
  phase: string;
}

const WORKFLOW_SHORTCUTS: WorkflowShortcut[] = [
  {
    title: "Platform Governance",
    description: "Manage multi-tenant organizations, suspensions, and platform metrics.",
    href: "/platform",
    icon: Globe,
    permission: "platform:manage",
    phase: "Platform",
  },
  {
    title: "Purchase Requisitions",
    description: "Create PRs, attach specifications, and route for budget validation.",
    href: "/requisitions",
    icon: ClipboardList,
    permission: "requisitions:read",
    phase: "Procure",
  },
  {
    title: "Approval Queue",
    description: "Review pending multi-tier PR and PO approval decisions.",
    href: "/approvals",
    icon: CheckSquare,
    permission: "approvals:read",
    phase: "Govern",
  },
  {
    title: "Supplier Directory",
    description: "Onboard vendors, verify compliance KYC, and review performance.",
    href: "/suppliers",
    icon: Users,
    permission: "suppliers:read",
    phase: "Source",
  },
  {
    title: "RFQs & Sourcing",
    description: "Publish requests for quotation and invite verified suppliers.",
    href: "/rfqs",
    icon: FileSpreadsheet,
    permission: "rfqs:read",
    phase: "Source",
  },
  {
    title: "Quotation Comparison",
    description: "Evaluate landed costs, lead times, and award winning bids.",
    href: "/quotations",
    icon: FileText,
    permission: "quotations:read",
    phase: "Source",
  },
  {
    title: "Purchase Orders",
    description: "Issue formal POs, manage revisions, and track acknowledgements.",
    href: "/purchase-orders",
    icon: ShoppingCart,
    permission: "po:read",
    phase: "Order",
  },
  {
    title: "Inventory & Warehouses",
    description: "Monitor stock balances, batch movements, and reorder thresholds.",
    href: "/inventory",
    icon: Warehouse,
    permission: "inventory:read",
    phase: "Fulfill",
  },
  {
    title: "Goods Receipt Notes",
    description: "Record inbound deliveries, QA acceptance, and inventory posting.",
    href: "/grns",
    icon: PackageCheck,
    permission: "grn:read",
    phase: "Fulfill",
  },
  {
    title: "Invoices & 3-Way Match",
    description: "Run PO–GRN–Invoice variance checks and finance ERP handoff.",
    href: "/invoices",
    icon: Receipt,
    permission: "invoices:read",
    phase: "Pay",
  },
  {
    title: "Supplier Portal",
    description: "Respond to invited RFQs, submit quotes, and acknowledge POs.",
    href: "/supplier-portal",
    icon: Store,
    permission: "quotations:submit",
    phase: "Vendor",
  },
  {
    title: "Spend Analytics",
    description: "Analyze category spend, budget adherence, and supplier lead times.",
    href: "/analytics",
    icon: BarChart3,
    permission: "analytics:read",
    phase: "Insights",
  },
  {
    title: "AI Procurement Copilot",
    description: "Query live tenant procurement, inventory, and invoice records.",
    href: "/copilot",
    icon: Bot,
    permission: "copilot:query",
    phase: "AI",
  },
  {
    title: "Workspace Settings",
    description: "Configure company profile, users, roles, departments, and budgets.",
    href: "/settings",
    icon: Settings,
    permission: "settings:read",
    phase: "Admin",
  },
  {
    title: "Immutable Audit Trail",
    description: "Inspect tamper-evident user actions and state snapshots.",
    href: "/audit-logs",
    icon: ShieldAlert,
    permission: "audit:read",
    phase: "Admin",
  },
];

function toNumber(value: string | number | undefined | null): number {
  const n = typeof value === "string" ? Number(value) : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export default function DashboardPage() {
  const { user, refreshUser } = useSession();

  const canReadAudit = hasPermission(user.role, "audit:read");
  const isSupplier = user.role === "SUPPLIER";

  const [departments, setDepartments] = React.useState<DepartmentRecord[]>([]);
  const [budgets, setBudgets] = React.useState<BudgetRecord[]>([]);
  const [auditLogs, setAuditLogs] = React.useState<AuditLogRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const loadDashboardData = React.useCallback(async (alsoRefreshSession = false) => {
    setLoading(true);
    setError(null);

    try {
      const requests: Promise<void>[] = [];

      if (alsoRefreshSession) {
        requests.push(refreshUser());
      }

      if (!isSupplier) {
        requests.push(
          apiFetch<unknown>("/api/v1/departments")
            .then((res) => {
              setDepartments(extractCollection<DepartmentRecord>(res, ["departments", "items"]));
            })
            .catch((err) => {
              if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) {
                setDepartments([]);
                return;
              }
              throw err;
            })
        );

        requests.push(
          apiFetch<unknown>("/api/v1/budgets")
            .then((res) => {
              setBudgets(extractCollection<BudgetRecord>(res, ["budgets", "items"]));
            })
            .catch((err) => {
              if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) {
                setBudgets([]);
                return;
              }
              throw err;
            })
        );
      }

      if (canReadAudit) {
        requests.push(
          apiFetch<unknown>("/api/v1/audit-logs?page=1&pageSize=6")
            .then((res) => {
              setAuditLogs(extractCollection<AuditLogRecord>(res, ["logs", "auditLogs", "items"]));
            })
            .catch((err) => {
              if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) {
                setAuditLogs([]);
                return;
              }
              throw err;
            })
        );
      }

      await Promise.all(requests);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load live workspace summary."
      );
    } finally {
      setLoading(false);
    }
  }, [canReadAudit, isSupplier, refreshUser]);

  React.useEffect(() => {
    void loadDashboardData();
  }, [loadDashboardData]);

  const departmentMap = React.useMemo(() => {
    const map = new Map<string, DepartmentRecord>();
    for (const dept of departments) {
      map.set(dept.id, dept);
    }
    return map;
  }, [departments]);

  const budgetTotals = React.useMemo(() => {
    let allocated = 0;
    let reserved = 0;
    let spent = 0;
    for (const b of budgets) {
      allocated += toNumber(b.allocatedAmount);
      reserved += toNumber(b.reservedAmount);
      spent += toNumber(b.spentAmount);
    }
    const utilized = reserved + spent;
    const utilizationPct = allocated > 0 ? Math.min(100, (utilized / allocated) * 100) : 0;
    return {
      allocated,
      reserved,
      spent,
      available: Math.max(0, allocated - utilized),
      utilizationPct,
    };
  }, [budgets]);

  const accessibleShortcuts = React.useMemo(
    () =>
      WORKFLOW_SHORTCUTS.filter((item) => {
        if (item.permission === "platform:manage" && user.isSuperAdmin) return true;
        return hasPermission(user.role, item.permission);
      }),
    [user.role, user.isSuperAdmin]
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
              Welcome back, {user.fullName.split(" ")[0]}
            </h1>
            <StatusBadge role={user.role} />
          </div>
          <p className="text-sm text-[var(--text-muted)]">
            Active tenant:{" "}
            <span className="font-medium text-[var(--text)]">{user.tenantName}</span>{" "}
            <span className="font-mono text-xs text-[var(--text-subtle)]">
              ({user.tenantSlug})
            </span>{" "}
            — Role: {getRoleLabel(user.role)}
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          loading={loading}
          onClick={() => void loadDashboardData(true)}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
        >
          Refresh Workspace
        </Button>
      </div>

      {error ? (
        <ErrorState message={error} onRetry={() => void loadDashboardData()} />
      ) : null}

      {/* Live Organizational Summary Cards */}
      {loading ? (
        <Card>
          <LoadingState compact message="Loading live workspace metrics..." />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  Workspace Identity
                </p>
                <p
                  className="truncate text-base font-semibold text-[var(--text)]"
                  title={user.tenantName}
                >
                  {user.tenantName}
                </p>
                <p className="truncate font-mono text-xs text-[var(--text-subtle)]">
                  Slug: {user.tenantSlug}
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
                <Building2 className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  {isSupplier ? "Portal Scope" : "Active Departments"}
                </p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {isSupplier ? "Vendor" : departments.length}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  {isSupplier
                    ? "Scoped to assigned RFQs & POs"
                    : "Configured cost centers"}
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
                <Users className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  Total Allocated Budget
                </p>
                <p
                  className="truncate text-2xl font-bold tabular-nums text-[var(--text)]"
                  title={isSupplier ? undefined : formatCurrency(budgetTotals.allocated)}
                >
                  {isSupplier ? "—" : formatCompactCurrency(budgetTotals.allocated)}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  {isSupplier
                    ? "Restricted to internal buyers"
                    : `${budgets.length} budget ledger(s)`}
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
                <Wallet className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  {canReadAudit ? "Recent Audit Events" : "Budget Utilization"}
                </p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {canReadAudit
                    ? auditLogs.length
                    : isSupplier
                      ? "—"
                      : `${budgetTotals.utilizationPct.toFixed(1)}%`}
                </p>
                <p
                  className="truncate text-xs text-[var(--text-subtle)]"
                  title={
                    !canReadAudit && !isSupplier
                      ? `Available: ${formatCurrency(budgetTotals.available)}`
                      : undefined
                  }
                >
                  {canReadAudit
                    ? "Latest recorded ledger actions"
                    : isSupplier
                      ? "External partner access"
                      : `Available: ${formatCompactCurrency(budgetTotals.available)}`}
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--warning-soft)] p-2 text-[var(--warning)]">
                <ShieldAlert className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Role-Adaptive Workflow Shortcuts */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-base font-semibold text-[var(--text)]">
              Authorized Modules &amp; Workflows
            </h2>
            <p className="text-xs text-[var(--text-muted)]">
              Modules filtered by your active RBAC role ({getRoleLabel(user.role)})
            </p>
          </div>
        </div>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {accessibleShortcuts.map((shortcut) => {
            const Icon = shortcut.icon;
            return (
              <Link key={shortcut.href} href={shortcut.href} className="group block">
                <Card className="h-full transition-colors group-hover:border-[var(--primary)]">
                  <CardContent className="flex h-full flex-col justify-between gap-3 pt-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex items-center gap-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--primary)] transition-colors group-hover:bg-[var(--primary-soft)]">
                          <Icon className="h-4 w-4" />
                        </div>
                        <div>
                          <p className="text-sm font-semibold text-[var(--text)] group-hover:text-[var(--primary)]">
                            {shortcut.title}
                          </p>
                          <span className="text-[11px] font-medium uppercase tracking-wider text-[var(--text-subtle)]">
                            {shortcut.phase}
                          </span>
                        </div>
                      </div>
                      <ArrowRight className="h-4 w-4 shrink-0 text-[var(--text-subtle)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--primary)]" />
                    </div>
                    <p className="text-xs text-[var(--text-muted)]">{shortcut.description}</p>
                  </CardContent>
                </Card>
              </Link>
            );
          })}
        </div>
      </section>

      {/* Live Budgets & Recent Audit Logs */}
      <div className="grid gap-6 lg:grid-cols-12">
        {!isSupplier ? (
          <Card className={canReadAudit ? "lg:col-span-6" : "lg:col-span-12"}>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Department Budgets</CardTitle>
                <CardDescription>
                  Live allocation, commitments, and spend from tenant budget ledger
                </CardDescription>
              </div>
              {hasPermission(user.role, "settings:read") ? (
                <Link href="/settings">
                  <Button variant="outline" size="sm">
                    Manage
                  </Button>
                </Link>
              ) : null}
            </CardHeader>
            <CardContent>
              {loading ? (
                <LoadingState compact />
              ) : budgets.length === 0 ? (
                <EmptyState
                  title="No department budgets configured"
                  description="Department budgets will appear here once allocated in Workspace Settings."
                />
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {budgets.map((b) => {
                    const dept = departmentMap.get(b.departmentId);
                    const allocated = toNumber(b.allocatedAmount);
                    const utilized = toNumber(b.reservedAmount) + toNumber(b.spentAmount);
                    const pct =
                      allocated > 0 ? Math.min(100, (utilized / allocated) * 100) : 0;

                    return (
                      <div key={b.id} className="py-3 first:pt-0 last:pb-0 space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <div className="min-w-0">
                            <span className="font-medium text-[var(--text)]">
                              {b.departmentName ?? dept?.name ?? "Department"}
                            </span>
                            <span className="ml-2 font-mono text-xs text-[var(--text-subtle)]">
                              {b.fiscalYear}
                            </span>
                          </div>
                          <span
                            className="shrink-0 font-mono text-xs font-medium tabular-nums text-[var(--text)]"
                            title={`${formatCurrency(utilized)} / ${formatCurrency(allocated)}`}
                          >
                            {formatCompactCurrency(utilized)} / {formatCompactCurrency(allocated)}
                          </span>
                        </div>
                        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--surface-muted)]">
                          <div
                            className="h-full rounded-full bg-[var(--primary)] transition-all"
                            style={{ width: `${pct}%` }}
                          />
                        </div>
                        <div className="flex flex-wrap justify-between gap-2 text-[11px] text-[var(--text-muted)] tabular-nums">
                          <span title={formatCurrency(b.reservedAmount)}>
                            Reserved: {formatCompactCurrency(b.reservedAmount)}
                          </span>
                          <span title={formatCurrency(b.spentAmount)}>
                            Spent: {formatCompactCurrency(b.spentAmount)}
                          </span>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </CardContent>
          </Card>
        ) : null}

        {canReadAudit ? (
          <Card className={!isSupplier ? "lg:col-span-6" : "lg:col-span-12"}>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Recent Governance Activity</CardTitle>
                <CardDescription>
                  Latest immutable events recorded for {user.tenantName}
                </CardDescription>
              </div>
              <Link href="/audit-logs">
                <Button variant="outline" size="sm">
                  View All
                </Button>
              </Link>
            </CardHeader>
            <CardContent>
              {loading ? (
                <LoadingState compact />
              ) : auditLogs.length === 0 ? (
                <EmptyState
                  title="No audit events yet"
                  description="Actions performed across procurement and administration will appear here."
                />
              ) : (
                <div className="divide-y divide-[var(--border)]">
                  {auditLogs.map((log) => (
                    <div
                      key={log.id}
                      className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0 text-xs"
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono font-semibold text-[var(--text)]">
                            {log.action}
                          </span>
                          <StatusBadge status={log.entityType} />
                        </div>
                        <p className="truncate text-[var(--text-muted)]">
                          {log.actorEmail ?? log.actorRole ?? "System"}
                          {log.entityId ? ` · ID: ${log.entityId.slice(0, 8)}…` : ""}
                        </p>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--text-subtle)]">
                        {formatDateTime(log.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
