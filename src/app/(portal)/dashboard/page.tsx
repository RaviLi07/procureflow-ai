"use client";

import * as React from "react";
import Link from "next/link";
import {
  AlertTriangle,
  ArrowRight,
  Award,
  BarChart3,
  Bot,
  CheckCircle2,
  CheckSquare,
  ClipboardList,
  Clock,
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
  TrendingUp,
  Users,
  Wallet,
  Warehouse,
} from "lucide-react";
import { apiFetch, ApiClientError } from "@/lib/api-client";
import { isRouteVisibleForRole } from "@/lib/contracts/navigation";
import { hasPermission, getRoleLabel, type PermissionKey } from "@/lib/contracts/rbac";
import {
  formatCompactCurrency,
  formatCompactNumber,
  formatCurrency,
  formatDate,
  formatDateTime,
} from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { EmptyState, ErrorState, LoadingState } from "@/components/ui/states";

interface DashboardTask {
  id: string;
  category: string;
  title: string;
  subtitle: string;
  status: string;
  href: string;
  actionLabel: string;
  priority: "high" | "medium" | "normal";
}

interface DepartmentRecord {
  id: string;
  code: string;
  name: string;
}

interface BudgetRecord {
  id: string;
  departmentId: string;
  fiscalYear: string;
  allocatedAmount: string | number;
  reservedAmount: string | number;
  spentAmount: string | number;
}

interface ReorderAlertRow {
  productId: string;
  sku: string;
  productName: string;
  totalOnHand: string;
  reorderLevel: string;
  severity: string;
}

interface AuditLogRecord {
  id: string;
  action: string;
  entityType: string;
  entityId?: string | null;
  actorRole?: string | null;
  createdAt: string;
}

interface InternalDashboardPayload {
  mode:
    | "PURCHASE_EXECUTIVE"
    | "DEPARTMENT_MANAGER"
    | "WAREHOUSE_MANAGER"
    | "FINANCE_EXECUTIVE"
    | "OPERATIONS";
  departments: DepartmentRecord[];
  budgets: BudgetRecord[];
  pipeline: {
    totalPrs: number;
    draftOrRevPrs: number;
    pendingPrs: number;
    approvedPrs: number;
    pendingApprovals: number;
    activeRfqs: number;
    evaluationRfqs: number;
    activePos: number;
    totalPoSpend: string;
    verifiedSuppliers: number;
    pendingSuppliers: number;
    draftGrns: number;
    postedGrns: number;
    totalInvoices: number;
    flaggedInvoices: number;
    inventoryValuation: string;
    unitsOnHand: string;
    shortageCount: number;
  };
  tasks: DashboardTask[];
  reorderAlerts: ReorderAlertRow[];
  auditLogs: AuditLogRecord[];
}

interface SupplierDashboardPayload {
  mode: "SUPPLIER";
  supplier: {
    id: string;
    supplierCode: string;
    legalName: string;
    verificationStatus: string;
    performanceScore: string;
    onTimeDeliveryRate: string;
    qualityRating: string;
  } | null;
  metrics: {
    performanceScore: string;
    onTimeDeliveryRate: string;
    qualityRating: string;
    openRfqsCount: number;
    submittedQuotesCount: number;
    activeOrdersCount: number;
    pendingAckCount: number;
    invoicesCount: number;
    totalOrderValue: string;
  };
  openRfqs: Array<{
    id: string;
    rfqNumber: string;
    title: string;
    status: string;
    submissionDeadline: string;
    responseStatus: string;
  }>;
  allInvitedRfqs: Array<{
    id: string;
    rfqNumber: string;
    title: string;
    status: string;
    submissionDeadline: string;
    responseStatus: string;
  }>;
  activeOrders: Array<{
    id: string;
    poNumber: string;
    status: string;
    totalAmount: string;
    currency: string;
    expectedDeliveryDate: string;
  }>;
  recentInvoices: Array<{
    id: string;
    internalInvoiceNumber: string;
    supplierInvoiceNumber: string;
    totalAmount: string;
    status: string;
    paymentStatus: string;
    dueDate: string;
  }>;
}

type DashboardResponse = InternalDashboardPayload | SupplierDashboardPayload;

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

  const [dashboard, setDashboard] = React.useState<DashboardResponse | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const loadDashboardData = React.useCallback(
    async (alsoRefreshSession = false) => {
      setLoading(true);
      setError(null);
      try {
        const [data] = await Promise.all([
          apiFetch<DashboardResponse>("/api/v1/dashboard"),
          alsoRefreshSession ? refreshUser() : Promise.resolve(),
        ]);
        setDashboard(data);
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Unable to load live workspace dashboard."
        );
      } finally {
        setLoading(false);
      }
    },
    [refreshUser]
  );

  React.useEffect(() => {
    void loadDashboardData(false);
  }, [loadDashboardData]);

  const accessibleShortcuts = React.useMemo(
    () =>
      WORKFLOW_SHORTCUTS.filter((item) =>
        isRouteVisibleForRole(user.role, item.href, item.permission, user.isSuperAdmin)
      ),
    [user.role, user.isSuperAdmin]
  );

  const firstName = user.fullName ? user.fullName.split(" ")[0] : user.email;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
              Welcome back, {firstName}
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

      {error ? <ErrorState message={error} onRetry={() => void loadDashboardData()} /> : null}

      {loading && !dashboard ? (
        <Card>
          <LoadingState compact message="Loading role-specific workspace..." />
        </Card>
      ) : dashboard?.mode === "SUPPLIER" ? (
        <SupplierDashboardView data={dashboard} />
      ) : dashboard ? (
        <InternalDashboardView data={dashboard} userRole={user.role} tenantName={user.tenantName} />
      ) : null}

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
              <Link key={shortcut.href} href={shortcut.href} prefetch={false} className="group block">
                <Card className="h-full transition-colors group-hover:border-[var(--primary)]">
                  <CardContent className="flex h-full flex-col justify-between gap-3 pt-4">
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-[var(--surface-muted)] text-[var(--primary)] transition-colors group-hover:bg-[var(--primary-soft)]">
                          <Icon className="h-4 w-4" />
                        </div>
                        <div className="min-w-0">
                          <p className="truncate text-sm font-semibold text-[var(--text)] group-hover:text-[var(--primary)]">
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
    </div>
  );
}

function SupplierDashboardView({ data }: { data: SupplierDashboardPayload }) {
  const { supplier, metrics, openRfqs, activeOrders, recentInvoices } = data;
  const perfScore = toNumber(metrics.performanceScore);
  const otdRate = toNumber(metrics.onTimeDeliveryRate);
  const qualityRate = toNumber(metrics.qualityRating);

  return (
    <div className="space-y-6">
      {/* Supplier Performance & Condition Analytics */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="flex items-start justify-between gap-3 pt-4">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">
                Vendor Performance
              </p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                {perfScore.toFixed(1)}%
              </p>
              <div className="flex items-center gap-1.5">
                <StatusBadge status={supplier?.verificationStatus ?? "PENDING"} />
              </div>
            </div>
            <div className="shrink-0 rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
              <Award className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between gap-3 pt-4">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">
                Delivery &amp; Quality
              </p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                {otdRate.toFixed(0)}% OTD
              </p>
              <p className="truncate text-xs text-[var(--text-subtle)]">
                Quality rating: {qualityRate.toFixed(1)}%
              </p>
            </div>
            <div className="shrink-0 rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
              <TrendingUp className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between gap-3 pt-4">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">
                RFQs Awaiting Quote
              </p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                {metrics.openRfqsCount}
              </p>
              <p className="truncate text-xs text-[var(--text-subtle)]">
                {metrics.submittedQuotesCount} quotation(s) submitted
              </p>
            </div>
            <div className="shrink-0 rounded-lg bg-[var(--warning-soft)] p-2 text-[var(--warning)]">
              <FileSpreadsheet className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between gap-3 pt-4">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">
                Active PO Value
              </p>
              <p
                className="truncate text-2xl font-bold tabular-nums text-[var(--text)]"
                title={formatCurrency(metrics.totalOrderValue)}
              >
                {formatCompactCurrency(metrics.totalOrderValue)}
              </p>
              <p className="truncate text-xs text-[var(--text-subtle)]">
                {metrics.activeOrdersCount} active PO(s) · {metrics.pendingAckCount} to ack
              </p>
            </div>
            <div className="shrink-0 rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
              <ShoppingCart className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Supplier Work Queue: Submit Quotes + Active POs / Invoices */}
      <div className="grid gap-6 lg:grid-cols-12">
        <Card className="lg:col-span-6">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle>RFQs Awaiting Your Quotation</CardTitle>
              <CardDescription>
                Open invitations ready for fast quote submission
              </CardDescription>
            </div>
            <Link href="/supplier-portal">
              <Button variant="outline" size="sm">
                Open Portal
              </Button>
            </Link>
          </CardHeader>
          <CardContent>
            {openRfqs.length === 0 ? (
              <EmptyState
                title="No pending RFQs to quote"
                description="When a buyer invites your organization to an active RFQ, a Submit Quote button will appear here."
              />
            ) : (
              <div className="divide-y divide-[var(--border)]">
                {openRfqs.map((rfq) => (
                  <div
                    key={rfq.id}
                    className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                  >
                    <div className="min-w-0 flex-1 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-xs font-semibold text-[var(--text)]">
                          {rfq.rfqNumber}
                        </span>
                        <StatusBadge status={rfq.status} />
                      </div>
                      <p className="truncate text-sm font-medium text-[var(--text)]">
                        {rfq.title}
                      </p>
                      <p className="text-xs text-[var(--text-muted)]">
                        Deadline: {formatDate(rfq.submissionDeadline)}
                      </p>
                    </div>
                    <Link href={`/supplier-portal?rfqId=${rfq.id}`}>
                      <Button variant="primary" size="sm">
                        Submit Quote
                      </Button>
                    </Link>
                  </div>
                ))}
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="lg:col-span-6">
          <CardHeader className="flex flex-row items-center justify-between gap-2">
            <div>
              <CardTitle>Your Orders &amp; Invoice Status</CardTitle>
              <CardDescription>
                Active purchase orders and payment progression
              </CardDescription>
            </div>
            <Link href="/supplier-portal">
              <Button variant="outline" size="sm">
                View All
              </Button>
            </Link>
          </CardHeader>
          <CardContent className="space-y-4">
            {activeOrders.length === 0 && recentInvoices.length === 0 ? (
              <EmptyState
                title="No active orders or invoices yet"
                description="Awarded purchase orders and submitted invoice statuses will appear here."
              />
            ) : (
              <>
                {activeOrders.length > 0 ? (
                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-subtle)]">
                      Purchase Orders
                    </p>
                    <div className="divide-y divide-[var(--border)]">
                      {activeOrders.slice(0, 4).map((po) => (
                        <div
                          key={po.id}
                          className="flex items-center justify-between gap-2 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-[var(--text)]">
                              {po.poNumber}
                            </span>
                            <span className="ml-2 text-[var(--text-muted)]">
                              Due {formatDate(po.expectedDeliveryDate)}
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <span
                              className="font-semibold tabular-nums text-[var(--text)]"
                              title={formatCurrency(po.totalAmount, po.currency)}
                            >
                              {formatCompactCurrency(po.totalAmount, po.currency)}
                            </span>
                            <StatusBadge status={po.status} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}

                {recentInvoices.length > 0 ? (
                  <div className="space-y-2">
                    <p className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-subtle)]">
                      Recent Invoices
                    </p>
                    <div className="divide-y divide-[var(--border)]">
                      {recentInvoices.slice(0, 4).map((inv) => (
                        <div
                          key={inv.id}
                          className="flex items-center justify-between gap-2 py-2 text-xs"
                        >
                          <div className="min-w-0">
                            <span className="font-mono font-semibold text-[var(--text)]">
                              {inv.supplierInvoiceNumber}
                            </span>
                            <span className="ml-2 text-[var(--text-muted)]">
                              ({inv.internalInvoiceNumber})
                            </span>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <StatusBadge status={inv.paymentStatus} />
                          </div>
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function InternalDashboardView({
  data,
  userRole,
  tenantName,
}: {
  data: InternalDashboardPayload;
  userRole: string;
  tenantName: string;
}) {
  const { mode, departments, budgets, pipeline, tasks, reorderAlerts, auditLogs } = data;

  const departmentMap = React.useMemo(() => {
    const map = new Map<string, DepartmentRecord>();
    for (const d of departments) map.set(d.id, d);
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

  const isOperations = mode === "OPERATIONS";
  const showBudgets =
    isOperations || mode === "DEPARTMENT_MANAGER" || mode === "FINANCE_EXECUTIVE";
  const showInventoryAlerts =
    (isOperations || mode === "WAREHOUSE_MANAGER") && reorderAlerts.length > 0;

  return (
    <div className="space-y-6">
      {/* Role-Tailored Top KPI Strip */}
      {mode === "PURCHASE_EXECUTIVE" ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">Assigned Tasks</p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {tasks.length}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  PRs, RFQs &amp; POs needing action
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
                <CheckCircle2 className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  Approved PRs for RFQ
                </p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {pipeline.approvedPrs}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  {pipeline.draftOrRevPrs} draft/revision PR(s)
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--warning-soft)] p-2 text-[var(--warning)]">
                <ClipboardList className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">Active RFQs</p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {pipeline.activeRfqs}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  {pipeline.evaluationRfqs} in bid evaluation
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
                <FileSpreadsheet className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">Active POs</p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {pipeline.activePos}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  {pipeline.verifiedSuppliers} verified supplier(s)
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
                <ShoppingCart className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>
        </div>
      ) : mode === "WAREHOUSE_MANAGER" ? (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  Inventory Valuation
                </p>
                <p
                  className="truncate text-2xl font-bold tabular-nums text-[var(--text)]"
                  title={formatCurrency(pipeline.inventoryValuation)}
                >
                  {formatCompactCurrency(pipeline.inventoryValuation)}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  {formatCompactNumber(pipeline.unitsOnHand)} units on hand
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
                <Warehouse className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  Inbound Tasks
                </p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {tasks.length}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  {pipeline.draftGrns} draft GRN(s) to post
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
                <PackageCheck className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">Reorder Alerts</p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {pipeline.shortageCount}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  SKUs at or below reorder level
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--warning-soft)] p-2 text-[var(--warning)]">
                <AlertTriangle className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">Posted GRNs</p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {pipeline.postedGrns}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  Recorded to stock ledger
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
                <CheckSquare className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>
        </div>
      ) : (
        /* OPERATIONS / COMPANY_ADMIN / PROCUREMENT_MANAGER / DEPT_MGR / FINANCE_EXEC */
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  {isOperations ? "Committed Spend" : "Assigned Tasks"}
                </p>
                <p
                  className="truncate text-2xl font-bold tabular-nums text-[var(--text)]"
                  title={isOperations ? formatCurrency(pipeline.totalPoSpend) : undefined}
                >
                  {isOperations
                    ? formatCompactCurrency(pipeline.totalPoSpend)
                    : tasks.length}
                </p>
                <p className="truncate text-xs text-[var(--text-subtle)]">
                  {isOperations
                    ? `${pipeline.activePos} active PO(s) · ${departments.length} dept(s)`
                    : "Pending actions for your role"}
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
                <TrendingUp className="h-4 w-4" />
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
                  title={formatCurrency(budgetTotals.allocated)}
                >
                  {formatCompactCurrency(budgetTotals.allocated)}
                </p>
                <p className="text-xs leading-snug text-[var(--text-subtle)]">
                  {budgetTotals.utilizationPct.toFixed(1)}% utilized ({budgets.length} ledger(s))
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
                  Approvals &amp; Sourcing
                </p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {pipeline.pendingApprovals}
                </p>
                <p className="text-xs leading-snug text-[var(--text-subtle)]">
                  Pending approvals · {pipeline.activeRfqs} active RFQ(s)
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
                <Clock className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between gap-3 pt-4">
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-xs font-medium text-[var(--text-muted)]">
                  {mode === "FINANCE_EXECUTIVE"
                    ? "Invoice Exceptions"
                    : "Stock & Invoice Risks"}
                </p>
                <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                  {mode === "FINANCE_EXECUTIVE"
                    ? pipeline.flaggedInvoices
                    : pipeline.shortageCount + pipeline.flaggedInvoices}
                </p>
                <p className="text-xs leading-snug text-[var(--text-subtle)]">
                  {pipeline.shortageCount} stock alerts · {pipeline.flaggedInvoices} 3-way flags
                </p>
              </div>
              <div className="shrink-0 rounded-lg bg-[var(--warning-soft)] p-2 text-[var(--warning)]">
                <ShieldAlert className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Operations Full Lifecycle Pipeline Strip */}
      {isOperations ? (
        <Card>
          <CardHeader className="pb-3">
            <CardTitle>Live End-to-End Operations Pipeline</CardTitle>
            <CardDescription>
              Real-time transaction counts across the entire procurement lifecycle
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-7">
              {[
                { label: "PRs Pending", value: pipeline.pendingPrs, href: "/requisitions" },
                { label: "Approvals Due", value: pipeline.pendingApprovals, href: "/approvals" },
                { label: "Active RFQs", value: pipeline.activeRfqs, href: "/rfqs" },
                { label: "In Evaluation", value: pipeline.evaluationRfqs, href: "/quotations" },
                { label: "Active POs", value: pipeline.activePos, href: "/purchase-orders" },
                { label: "Posted GRNs", value: pipeline.postedGrns, href: "/grns" },
                { label: "Invoices", value: pipeline.totalInvoices, href: "/invoices" },
              ].map((stage) => (
                <Link
                  key={stage.label}
                  href={stage.href}
                  className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-3 py-2.5 transition-colors hover:border-[var(--primary)]"
                >
                  <p className="truncate text-[11px] font-medium text-[var(--text-muted)]">
                    {stage.label}
                  </p>
                  <p className="mt-1 text-xl font-bold tabular-nums text-[var(--text)]">
                    {stage.value}
                  </p>
                </Link>
              ))}
            </div>
          </CardContent>
        </Card>
      ) : null}

      {/* Role-Specific Assigned Tasks Queue */}
      <Card>
        <CardHeader className="flex flex-row items-center justify-between gap-2">
          <div>
            <CardTitle>
              {mode === "PURCHASE_EXECUTIVE"
                ? "Your Assigned Procurement Tasks"
                : mode === "DEPARTMENT_MANAGER"
                  ? "Pending Department Approvals"
                  : mode === "WAREHOUSE_MANAGER"
                    ? "Warehouse Receiving & GRN Tasks"
                    : mode === "FINANCE_EXECUTIVE"
                      ? "Finance & 3-Way Matching Queue"
                      : "Operations Action Queue"}
            </CardTitle>
            <CardDescription>
              Prioritized work items requiring action by {getRoleLabel(userRole as never)}
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          {tasks.length === 0 ? (
            <EmptyState
              title="All caught up"
              description="There are no pending tasks assigned to your queue right now."
            />
          ) : (
            <div className="divide-y divide-[var(--border)]">
              {tasks.map((task) => (
                <div
                  key={task.id}
                  className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0 flex-1 space-y-0.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="rounded bg-[var(--surface-muted)] px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        {task.category}
                      </span>
                      <StatusBadge status={task.status} />
                    </div>
                    <p className="truncate text-sm font-semibold text-[var(--text)]">
                      {task.title}
                    </p>
                    <p className="truncate text-xs text-[var(--text-muted)]">{task.subtitle}</p>
                  </div>
                  <Link href={task.href} className="shrink-0">
                    <Button
                      variant={task.priority === "high" ? "primary" : "outline"}
                      size="sm"
                      rightIcon={<ArrowRight className="h-3.5 w-3.5" />}
                    >
                      {task.actionLabel}
                    </Button>
                  </Link>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>

      {/* Secondary Panels: Budgets, Reorder Alerts, Audit Logs */}
      <div className="grid gap-6 lg:grid-cols-12">
        {showBudgets ? (
          <Card className={auditLogs.length > 0 || showInventoryAlerts ? "lg:col-span-6" : "lg:col-span-12"}>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Department Budgets</CardTitle>
                <CardDescription>
                  Live allocation, commitments, and spend from tenant budget ledger
                </CardDescription>
              </div>
              {hasPermission(userRole as never, "settings:read") ? (
                <Link href="/settings">
                  <Button variant="outline" size="sm">
                    Manage
                  </Button>
                </Link>
              ) : null}
            </CardHeader>
            <CardContent>
              {budgets.length === 0 ? (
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
                      <div key={b.id} className="space-y-1.5 py-3 first:pt-0 last:pb-0">
                        <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                          <div className="min-w-0">
                            <span className="font-medium text-[var(--text)]">
                              {dept?.name ?? "Department"}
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

        {showInventoryAlerts ? (
          <Card className={showBudgets && auditLogs.length === 0 ? "lg:col-span-6" : "lg:col-span-6"}>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Inventory Reorder Alerts</CardTitle>
                <CardDescription>
                  Products currently below configured reorder levels
                </CardDescription>
              </div>
              <Link href="/inventory">
                <Button variant="outline" size="sm">
                  Inventory
                </Button>
              </Link>
            </CardHeader>
            <CardContent>
              <div className="divide-y divide-[var(--border)]">
                {reorderAlerts.map((item) => (
                  <div
                    key={item.productId}
                    className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0 text-xs"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold text-[var(--text)]">
                        {item.productName}
                      </p>
                      <p className="font-mono text-[11px] text-[var(--text-muted)]">
                        {item.sku} · On hand: {toNumber(item.totalOnHand)} / Min:{" "}
                        {toNumber(item.reorderLevel)}
                      </p>
                    </div>
                    <StatusBadge status={item.severity} />
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        ) : null}

        {auditLogs.length > 0 ? (
          <Card className={showBudgets || showInventoryAlerts ? "lg:col-span-6" : "lg:col-span-12"}>
            <CardHeader className="flex flex-row items-center justify-between gap-2">
              <div>
                <CardTitle>Recent Governance Activity</CardTitle>
                <CardDescription>
                  Latest immutable events recorded for {tenantName}
                </CardDescription>
              </div>
              <Link href="/audit-logs">
                <Button variant="outline" size="sm">
                  View All
                </Button>
              </Link>
            </CardHeader>
            <CardContent>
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
                        {log.actorRole ?? "System"}
                        {log.entityId ? ` · ID: ${log.entityId.slice(0, 8)}…` : ""}
                      </p>
                    </div>
                    <span className="shrink-0 font-mono text-[11px] text-[var(--text-subtle)]">
                      {formatDateTime(log.createdAt)}
                    </span>
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>
        ) : null}
      </div>
    </div>
  );
}
