"use client";

import * as React from "react";
import {
  CheckCircle2,
  CheckSquare,
  Clock,
  Eye,
  GitBranch,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Trash2,
  Wallet,
  XCircle,
} from "lucide-react";
import { apiFetch, ApiClientError, extractCollection } from "@/lib/api-client";
import { ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import { getRoleLabel, hasPermission } from "@/lib/contracts/rbac";
import { dec, sumMoney } from "@/lib/decimal";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, Input, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState, SuccessBanner } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

type ApprovalsTab = "inbox" | "workflows";
type DecisionType = "APPROVED" | "REJECTED" | "REVISION_REQUESTED";

interface InboxItem {
  stepId: string;
  entityType: "REQUISITION" | "PURCHASE_ORDER" | string;
  entityId: string;
  workflowId?: string | null;
  workflowName?: string | null;
  stepOrder: number;
  requiredRoleKey: string;
  assignedApproverId?: string | null;
  status: string;
  createdAt: string;
  documentNumber: string;
  revisionNumber: number;
  title: string;
  departmentId?: string | null;
  departmentCode?: string | null;
  departmentName?: string | null;
  requesterId: string;
  requesterName: string;
  currency: string;
  amount: string;
  entityStatus: string;
  dueDate?: string | null;
  submittedAt?: string | null;
}

interface WorkflowStepConfig {
  stepOrder: number;
  roleKey: RoleKey;
  approverUserId?: string | null;
  mandatory: boolean;
}

interface ApprovalWorkflowRecord {
  id: string;
  name: string;
  departmentId?: string | null;
  departmentCode?: string | null;
  departmentName?: string | null;
  categoryId?: string | null;
  categoryName?: string | null;
  minAmount: string;
  maxAmount?: string | null;
  stepsConfig: WorkflowStepConfig[];
  priority: number;
  isActive: boolean;
  createdAt: string;
}

interface DepartmentRecord {
  id: string;
  code: string;
  name: string;
}

interface CategoryRecord {
  id: string;
  code: string;
  name: string;
}

interface TenantUserRecord {
  userId: string;
  fullName: string;
  email: string;
  roleKey: RoleKey;
}

interface RequisitionPreview {
  id: string;
  prNumber: string;
  revisionNumber: number;
  title: string;
  justification?: string | null;
  departmentName: string;
  departmentCode: string;
  warehouseName: string;
  requesterName: string;
  requiredDeliveryDate: string;
  currency: string;
  estimatedTotal: string;
  status: string;
  items: Array<{
    id: string;
    lineNumber: number;
    productSku: string;
    productName: string;
    description?: string | null;
    quantity: string;
    unit: string;
    estimatedUnitPrice: string;
    estimatedLineTotal: string;
  }>;
  approvalSteps: Array<{
    id: string;
    stepOrder: number;
    requiredRoleKey: string;
    status: string;
    actedByName?: string | null;
    comments?: string | null;
    actedAt?: string | null;
  }>;
}

const APPROVER_ROLES = ROLE_KEYS.filter((r) => hasPermission(r, "approvals:decide"));

export default function ApprovalsPage() {
  const { user } = useSession();

  const canRead = hasPermission(user.role, "approvals:read");
  const canDecide = hasPermission(user.role, "approvals:decide");
  const canConfigure = hasPermission(user.role, "approvals:configure");
  const canReadUsers = hasPermission(user.role, "users:read");

  const [activeTab, setActiveTab] = React.useState<ApprovalsTab>("inbox");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  const [inboxItems, setInboxItems] = React.useState<InboxItem[]>([]);
  const [workflows, setWorkflows] = React.useState<ApprovalWorkflowRecord[]>([]);
  const [departments, setDepartments] = React.useState<DepartmentRecord[]>([]);
  const [categories, setCategories] = React.useState<CategoryRecord[]>([]);
  const [usersList, setUsersList] = React.useState<TenantUserRecord[]>([]);

  // Decision Modal
  const [decisionOpen, setDecisionOpen] = React.useState(false);
  const [decisionTarget, setDecisionTarget] = React.useState<InboxItem | null>(null);
  const [decisionType, setDecisionType] = React.useState<DecisionType>("APPROVED");
  const [decisionComments, setDecisionComments] = React.useState("");
  const [decisionSubmitting, setDecisionSubmitting] = React.useState(false);
  const [decisionError, setDecisionError] = React.useState<string | null>(null);

  // Entity Preview Modal
  const [previewOpen, setPreviewOpen] = React.useState(false);
  const [previewLoading, setPreviewLoading] = React.useState(false);
  const [previewError, setPreviewError] = React.useState<string | null>(null);
  const [previewData, setPreviewData] = React.useState<RequisitionPreview | null>(null);

  // Create Workflow Modal
  const [wfOpen, setWfOpen] = React.useState(false);
  const [wfName, setWfName] = React.useState("");
  const [wfDepartmentId, setWfDepartmentId] = React.useState("");
  const [wfCategoryId, setWfCategoryId] = React.useState("");
  const [wfMinAmount, setWfMinAmount] = React.useState("0");
  const [wfMaxAmount, setWfMaxAmount] = React.useState("");
  const [wfPriority, setWfPriority] = React.useState("10");
  const [wfSteps, setWfSteps] = React.useState<
    Array<{ key: string; roleKey: RoleKey; approverUserId: string; mandatory: boolean }>
  >([
    { key: "s1", roleKey: "DEPARTMENT_MANAGER", approverUserId: "", mandatory: true },
  ]);
  const [wfSaving, setWfSaving] = React.useState(false);
  const [wfError, setWfError] = React.useState<string | null>(null);

  const loadData = React.useCallback(async () => {
    if (!canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [inboxRes, wfRes, deptRes, catRes, usersRes] = await Promise.all([
        apiFetch<unknown>("/api/v1/approvals/inbox"),
        apiFetch<unknown>("/api/v1/approvals/workflows"),
        apiFetch<unknown>("/api/v1/departments?pageSize=100").catch(() => []),
        apiFetch<unknown>("/api/v1/categories").catch(() => []),
        canReadUsers
          ? apiFetch<unknown>("/api/v1/users?pageSize=100&status=ACTIVE").catch(() => [])
          : Promise.resolve([]),
      ]);

      setInboxItems(extractCollection<InboxItem>(inboxRes));
      setWorkflows(extractCollection<ApprovalWorkflowRecord>(wfRes));
      setDepartments(extractCollection<DepartmentRecord>(deptRes));
      setCategories(extractCollection<CategoryRecord>(catRes));
      setUsersList(extractCollection<TenantUserRecord>(usersRes));
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Failed to load approval queue and workflows."
      );
    } finally {
      setLoading(false);
    }
  }, [canRead, canReadUsers]);

  React.useEffect(() => {
    void loadData();
  }, [loadData]);

  function openDecisionModal(item: InboxItem, decision: DecisionType) {
    setDecisionTarget(item);
    setDecisionType(decision);
    setDecisionComments("");
    setDecisionError(null);
    setDecisionOpen(true);
  }

  async function submitDecision() {
    if (!decisionTarget) return;
    setDecisionSubmitting(true);
    setDecisionError(null);
    try {
      const res = await apiFetch<{ entityStatus: string }>(
        `/api/v1/approvals/${decisionTarget.stepId}/decide`,
        {
          method: "POST",
          json: {
            decision: decisionType,
            comments: decisionComments.trim() || undefined,
          },
        }
      );
      setBanner(
        `${decisionTarget.documentNumber} Step ${decisionTarget.stepOrder} marked ${decisionType.replace(/_/g, " ")}. Document status: ${res.entityStatus}.`
      );
      setDecisionOpen(false);
      await loadData();
    } catch (err) {
      setDecisionError(
        err instanceof ApiClientError ? err.message : "Failed to submit approval decision."
      );
    } finally {
      setDecisionSubmitting(false);
    }
  }

  async function openEntityPreview(item: InboxItem) {
    if (item.entityType !== "REQUISITION") return;
    setPreviewOpen(true);
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const data = await apiFetch<RequisitionPreview>(`/api/v1/requisitions/${item.entityId}`);
      setPreviewData(data);
    } catch (err) {
      setPreviewError(
        err instanceof ApiClientError ? err.message : "Failed to load requisition preview."
      );
    } finally {
      setPreviewLoading(false);
    }
  }

  function openNewWorkflowModal() {
    setWfError(null);
    setWfName("");
    setWfDepartmentId("");
    setWfCategoryId("");
    setWfMinAmount("0");
    setWfMaxAmount("");
    setWfPriority("15");
    setWfSteps([
      {
        key: `step-${Date.now()}`,
        roleKey: "DEPARTMENT_MANAGER",
        approverUserId: "",
        mandatory: true,
      },
    ]);
    setWfOpen(true);
  }

  function addWorkflowStep() {
    setWfSteps((prev) => [
      ...prev,
      {
        key: `step-${Date.now()}-${prev.length}`,
        roleKey: prev.length === 1 ? "PROCUREMENT_MANAGER" : "FINANCE_EXECUTIVE",
        approverUserId: "",
        mandatory: true,
      },
    ]);
  }

  async function handleCreateWorkflow() {
    setWfError(null);
    if (!wfName.trim()) {
      setWfError("Workflow name is required.");
      return;
    }
    if (wfSteps.length === 0) {
      setWfError("At least one approval step is required.");
      return;
    }

    setWfSaving(true);
    try {
      await apiFetch("/api/v1/approvals/workflows", {
        method: "POST",
        json: {
          name: wfName.trim(),
          departmentId: wfDepartmentId || null,
          categoryId: wfCategoryId || null,
          minAmount: wfMinAmount || "0",
          maxAmount: wfMaxAmount.trim() ? wfMaxAmount.trim() : null,
          priority: Number(wfPriority) || 100,
          isActive: true,
          stepsConfig: wfSteps.map((s, idx) => ({
            stepOrder: idx + 1,
            roleKey: s.roleKey,
            approverUserId: s.approverUserId || null,
            mandatory: s.mandatory,
          })),
        },
      });
      setBanner(`Approval workflow "${wfName.trim()}" created.`);
      setWfOpen(false);
      await loadData();
    } catch (err) {
      setWfError(
        err instanceof ApiClientError ? err.message : "Failed to create approval workflow."
      );
    } finally {
      setWfSaving(false);
    }
  }

  async function toggleWorkflowActive(wf: ApprovalWorkflowRecord) {
    try {
      await apiFetch("/api/v1/approvals/workflows", {
        method: "PATCH",
        json: {
          id: wf.id,
          isActive: !wf.isActive,
        },
      });
      setBanner(
        `Workflow "${wf.name}" ${!wf.isActive ? "activated" : "deactivated"}.`
      );
      await loadData();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Failed to update workflow status."
      );
    }
  }

  const pendingTotalValue = React.useMemo(
    () => sumMoney(inboxItems.map((i) => i.amount)),
    [inboxItems]
  );

  const inboxColumns: DataTableColumn<InboxItem>[] = [
    {
      key: "document",
      header: "Document",
      render: (row) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs font-semibold text-[var(--primary)]">
              {row.documentNumber}
            </span>
            <Badge variant="neutral" className="text-[10px]">
              {row.entityType === "PURCHASE_ORDER" ? "PO" : "PR"}
            </Badge>
            {row.revisionNumber > 1 ? (
              <Badge variant="purple" className="text-[10px]">
                Rev {row.revisionNumber}
              </Badge>
            ) : null}
          </div>
          <p className="max-w-xs truncate text-xs font-medium text-[var(--text)]">{row.title}</p>
        </div>
      ),
    },
    {
      key: "department",
      header: "Department & Requester",
      render: (row) => (
        <div className="text-xs">
          <p className="font-medium text-[var(--text)]">
            {row.departmentName ?? "—"}
          </p>
          <p className="text-[var(--text-muted)]">{row.requesterName}</p>
        </div>
      ),
    },
    {
      key: "step",
      header: "Approval Tier",
      render: (row) => (
        <div className="space-y-0.5 text-xs">
          <Badge variant="warning">
            Step {row.stepOrder} · {row.requiredRoleKey.replace(/_/g, " ")}
          </Badge>
          {row.workflowName ? (
            <p className="text-[11px] text-[var(--text-subtle)]">{row.workflowName}</p>
          ) : null}
        </div>
      ),
    },
    {
      key: "amount",
      header: "Amount",
      align: "right",
      render: (row) => (
        <span className="font-mono text-xs font-semibold tabular-nums text-[var(--text)]">
          {formatCurrency(row.amount, row.currency)}
        </span>
      ),
    },
    {
      key: "submittedAt",
      header: "Submitted",
      render: (row) => (
        <span className="font-mono text-xs text-[var(--text-muted)]">
          {formatDateTime(row.submittedAt ?? row.createdAt)}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Decision",
      align: "right",
      render: (row) => (
        <div className="flex flex-wrap items-center justify-end gap-1.5">
          {row.entityType === "REQUISITION" ? (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => void openEntityPreview(row)}
              leftIcon={<Eye className="h-3.5 w-3.5" />}
            >
              Details
            </Button>
          ) : null}
          {canDecide ? (
            <>
              <Button
                variant="primary"
                size="sm"
                onClick={() => openDecisionModal(row, "APPROVED")}
                leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
              >
                Approve
              </Button>
              <Button
                variant="outline"
                size="sm"
                onClick={() => openDecisionModal(row, "REVISION_REQUESTED")}
                leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
              >
                Revise
              </Button>
              <Button
                variant="danger"
                size="sm"
                onClick={() => openDecisionModal(row, "REJECTED")}
                leftIcon={<XCircle className="h-3.5 w-3.5" />}
              >
                Reject
              </Button>
            </>
          ) : null}
        </div>
      ),
    },
  ];

  if (!canRead) {
    return (
      <ErrorState
        title="Access Restricted"
        message={`Your current role (${getRoleLabel(user.role)}) does not have permission to view approvals.`}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Approval Engine &amp; Queue
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Review pending multi-tier requisitions/POs and configure organization approval rules.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            loading={loading}
            onClick={() => void loadData()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
          {canConfigure ? (
            <Button
              variant="primary"
              size="sm"
              onClick={openNewWorkflowModal}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              New Approval Workflow
            </Button>
          ) : null}
        </div>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}
      {error ? <ErrorState message={error} onRetry={() => void loadData()} /> : null}

      {/* Summary KPIs */}
      <div className="grid gap-4 sm:grid-cols-3">
        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div>
              <p className="text-xs font-medium text-[var(--text-muted)]">Pending My Action</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-[var(--text)]">
                {inboxItems.length}
              </p>
            </div>
            <div className="rounded-lg bg-[var(--warning-soft)] p-2 text-[var(--warning)]">
              <CheckSquare className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div>
              <p className="text-xs font-medium text-[var(--text-muted)]">Pending Queue Value</p>
              <p className="mt-1 text-xl font-bold tabular-nums text-[var(--text)]">
                {formatCurrency(pendingTotalValue)}
              </p>
            </div>
            <div className="rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
              <Wallet className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div>
              <p className="text-xs font-medium text-[var(--text-muted)]">Active Workflows</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-[var(--text)]">
                {workflows.filter((w) => w.isActive).length}
              </p>
            </div>
            <div className="rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
              <GitBranch className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-[var(--border)]">
        <button
          type="button"
          onClick={() => setActiveTab("inbox")}
          className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
            activeTab === "inbox"
              ? "border-[var(--primary)] text-[var(--primary)]"
              : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
          }`}
        >
          <Clock className="h-4 w-4" />
          Approval Inbox{loading ? "" : ` (${inboxItems.length})`}
        </button>
        <button
          type="button"
          onClick={() => setActiveTab("workflows")}
          className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors ${
            activeTab === "workflows"
              ? "border-[var(--primary)] text-[var(--primary)]"
              : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
          }`}
        >
          <ShieldCheck className="h-4 w-4" />
          Configurable Workflows{loading ? "" : ` (${workflows.length})`}
        </button>
      </div>

      {activeTab === "inbox" ? (
        <DataTable
          columns={inboxColumns}
          data={inboxItems}
          keyExtractor={(row) => row.stepId}
          loading={loading}
          error={error}
          onRetry={() => void loadData()}
          emptyTitle="Approval inbox is clear"
          emptyDescription="No pending requisition or purchase order approval steps currently require your action."
        />
      ) : (
        <div className="space-y-4">
          {loading ? (
            <Card>
              <LoadingState compact message="Loading approval workflows..." />
            </Card>
          ) : workflows.length === 0 ? (
            <EmptyState
              title="No custom workflows configured"
              description="Create amount, department, or category-based multi-tier approval workflows."
              action={
                canConfigure ? (
                  <Button
                    variant="primary"
                    size="sm"
                    onClick={openNewWorkflowModal}
                    leftIcon={<Plus className="h-4 w-4" />}
                  >
                    New Approval Workflow
                  </Button>
                ) : undefined
              }
            />
          ) : (
            <div className="grid gap-4">
              {workflows.map((wf) => (
                <Card key={wf.id}>
                  <CardHeader className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="purple">Priority {wf.priority}</Badge>
                        <CardTitle>{wf.name}</CardTitle>
                        <StatusBadge status={wf.isActive ? "ACTIVE" : "INACTIVE"} />
                      </div>
                      <CardDescription>
                        Scope:{" "}
                        {wf.departmentName
                          ? `${wf.departmentName} (${wf.departmentCode})`
                          : "All Departments"}{" "}
                        · {wf.categoryName ? wf.categoryName : "All Categories"} · Amount:{" "}
                        <span className="font-mono">
                          {formatCurrency(wf.minAmount)} –{" "}
                          {wf.maxAmount ? formatCurrency(wf.maxAmount) : "Unlimited"}
                        </span>
                      </CardDescription>
                    </div>
                    {canConfigure ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => void toggleWorkflowActive(wf)}
                      >
                        {wf.isActive ? "Deactivate" : "Activate"}
                      </Button>
                    ) : null}
                  </CardHeader>
                  <CardContent>
                    <div className="flex flex-wrap items-center gap-2">
                      {[...wf.stepsConfig]
                        .sort((a, b) => a.stepOrder - b.stepOrder)
                        .map((step, idx) => (
                          <React.Fragment key={`${wf.id}-step-${step.stepOrder}`}>
                            {idx > 0 ? (
                              <span className="text-xs text-[var(--text-subtle)]">→</span>
                            ) : null}
                            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/50 px-3 py-1.5 text-xs">
                              <span className="font-mono font-semibold text-[var(--primary)]">
                                #{step.stepOrder}
                              </span>
                              <span className="font-medium text-[var(--text)]">
                                {getRoleLabel(step.roleKey)}
                              </span>
                              {step.mandatory ? (
                                <Badge variant="info" className="text-[10px]">
                                  Required
                                </Badge>
                              ) : null}
                            </div>
                          </React.Fragment>
                        ))}
                    </div>
                  </CardContent>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Decision Confirmation Modal */}
      <Modal
        open={decisionOpen}
        onClose={() => setDecisionOpen(false)}
        size="md"
        title={
          decisionType === "APPROVED"
            ? "Approve Step"
            : decisionType === "REVISION_REQUESTED"
              ? "Request Revision"
              : "Reject Document"
        }
        description={
          decisionTarget
            ? `${decisionTarget.documentNumber} · ${decisionTarget.title} (${formatCurrency(
                decisionTarget.amount,
                decisionTarget.currency
              )})`
            : undefined
        }
        footer={
          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => setDecisionOpen(false)}
              disabled={decisionSubmitting}
            >
              Cancel
            </Button>
            <Button
              variant={decisionType === "REJECTED" ? "danger" : "primary"}
              loading={decisionSubmitting}
              onClick={() => void submitDecision()}
            >
              Confirm {decisionType.replace(/_/g, " ")}
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {decisionError ? <ErrorState message={decisionError} /> : null}
          {decisionType === "REJECTED" ? (
            <div className="rounded-lg border border-red-200 bg-[var(--danger-soft)] px-3.5 py-2.5 text-xs text-[var(--text)] dark:border-red-900">
              Rejecting this requisition will release its reserved department budget back to the
              available balance.
            </div>
          ) : decisionType === "REVISION_REQUESTED" ? (
            <div className="rounded-lg border border-amber-200 bg-[var(--warning-soft)] px-3.5 py-2.5 text-xs text-[var(--text)] dark:border-amber-900">
              Requesting revision returns this requisition to the requester for edits and
              resubmission.
            </div>
          ) : null}

          <FormField label="Comments / Decision Notes">
            <Textarea
              value={decisionComments}
              onChange={(e) => setDecisionComments(e.target.value)}
              placeholder={
                decisionType === "APPROVED"
                  ? "Optional approval remarks..."
                  : "Provide clear feedback or justification..."
              }
              rows={3}
            />
          </FormField>
        </div>
      </Modal>

      {/* PR Preview Modal */}
      <Modal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        size="xl"
        title={
          previewData
            ? `${previewData.prNumber} (Rev ${previewData.revisionNumber})`
            : "Requisition Summary"
        }
        description={previewData?.title}
      >
        {previewLoading ? (
          <LoadingState compact message="Loading requisition details..." />
        ) : previewError ? (
          <ErrorState message={previewError} />
        ) : previewData ? (
          <div className="space-y-4 text-xs">
            <div className="grid gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 p-3 sm:grid-cols-3">
              <div>
                <span className="text-[var(--text-subtle)]">Department</span>
                <p className="mt-0.5 font-medium text-[var(--text)]">
                  {previewData.departmentName} ({previewData.departmentCode})
                </p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Requester</span>
                <p className="mt-0.5 font-medium text-[var(--text)]">{previewData.requesterName}</p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Required By</span>
                <p className="mt-0.5 font-mono font-medium text-[var(--text)]">
                  {formatDate(previewData.requiredDeliveryDate)}
                </p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Warehouse</span>
                <p className="mt-0.5 font-medium text-[var(--text)]">{previewData.warehouseName}</p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Total Amount</span>
                <p className="mt-0.5 font-mono text-sm font-bold text-[var(--text)]">
                  {formatCurrency(previewData.estimatedTotal, previewData.currency)}
                </p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Status</span>
                <div className="mt-0.5">
                  <StatusBadge status={previewData.status} />
                </div>
              </div>
              {previewData.justification ? (
                <div className="sm:col-span-3">
                  <span className="text-[var(--text-subtle)]">Justification</span>
                  <p className="mt-0.5 text-[var(--text)]">{previewData.justification}</p>
                </div>
              ) : null}
            </div>

            <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-muted)]">
                    <th className="px-3 py-2">#</th>
                    <th className="px-3 py-2">Product</th>
                    <th className="px-3 py-2 text-right">Qty</th>
                    <th className="px-3 py-2 text-right">Unit Price</th>
                    <th className="px-3 py-2 text-right">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {previewData.items.map((item) => (
                    <tr key={item.id}>
                      <td className="px-3 py-2 font-mono">{item.lineNumber}</td>
                      <td className="px-3 py-2">
                        <p className="font-medium text-[var(--text)]">
                          {item.productSku} · {item.productName}
                        </p>
                        {item.description ? (
                          <p className="text-[var(--text-muted)]">{item.description}</p>
                        ) : null}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {dec(item.quantity).toFixed(2)} {item.unit}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">
                        {formatCurrency(item.estimatedUnitPrice, previewData.currency)}
                      </td>
                      <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                        {formatCurrency(item.estimatedLineTotal, previewData.currency)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Configure New Approval Workflow Modal */}
      <Modal
        open={wfOpen}
        onClose={() => setWfOpen(false)}
        size="lg"
        title="Configure Approval Workflow"
        description="Define threshold ranges, department/category scope, and ordered approval hierarchy."
        footer={
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => setWfOpen(false)} disabled={wfSaving}>
              Cancel
            </Button>
            <Button
              variant="primary"
              loading={wfSaving}
              onClick={() => void handleCreateWorkflow()}
            >
              Create Workflow
            </Button>
          </div>
        }
      >
        <div className="space-y-4">
          {wfError ? <ErrorState message={wfError} /> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Workflow Name" required className="sm:col-span-2">
              <Input
                value={wfName}
                onChange={(e) => setWfName(e.target.value)}
                placeholder="e.g., IT Capital Equipment > 1L"
              />
            </FormField>

            <FormField label="Department Scope (Optional)">
              <Select
                value={wfDepartmentId}
                onChange={(e) => setWfDepartmentId(e.target.value)}
                options={[
                  { label: "All Departments", value: "" },
                  ...departments.map((d) => ({
                    label: `${d.name} (${d.code})`,
                    value: d.id,
                  })),
                ]}
              />
            </FormField>

            <FormField label="Category Scope (Optional)">
              <Select
                value={wfCategoryId}
                onChange={(e) => setWfCategoryId(e.target.value)}
                options={[
                  { label: "All Categories", value: "" },
                  ...categories.map((c) => ({
                    label: `${c.name} (${c.code})`,
                    value: c.id,
                  })),
                ]}
              />
            </FormField>

            <FormField label="Minimum Amount" required>
              <Input
                type="number"
                min="0"
                step="0.01"
                value={wfMinAmount}
                onChange={(e) => setWfMinAmount(e.target.value)}
              />
            </FormField>

            <FormField label="Maximum Amount (Blank = Unlimited)">
              <Input
                type="number"
                min="0"
                step="0.01"
                value={wfMaxAmount}
                onChange={(e) => setWfMaxAmount(e.target.value)}
                placeholder="Unlimited"
              />
            </FormField>

            <FormField
              label="Rule Priority (Lower = Evaluated First)"
              required
              className="sm:col-span-2"
            >
              <Input
                type="number"
                min="1"
                max="10000"
                value={wfPriority}
                onChange={(e) => setWfPriority(e.target.value)}
              />
            </FormField>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Approval Hierarchy Steps ({wfSteps.length})
              </h4>
              <Button
                variant="outline"
                size="sm"
                onClick={addWorkflowStep}
                leftIcon={<Plus className="h-3.5 w-3.5" />}
              >
                Add Tier
              </Button>
            </div>

            <div className="space-y-2">
              {wfSteps.map((step, idx) => (
                <div
                  key={step.key}
                  className="grid gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/30 p-3 sm:grid-cols-12 sm:items-end"
                >
                  <div className="sm:col-span-5">
                    <FormField label={`Tier #${idx + 1} Role`} required>
                      <Select
                        value={step.roleKey}
                        onChange={(e) =>
                          setWfSteps((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, roleKey: e.target.value as RoleKey } : s
                            )
                          )
                        }
                        options={APPROVER_ROLES.map((r) => ({
                          label: getRoleLabel(r),
                          value: r,
                        }))}
                      />
                    </FormField>
                  </div>

                  <div className="sm:col-span-5">
                    <FormField label="Specific Approver (Optional)">
                      <Select
                        value={step.approverUserId}
                        onChange={(e) =>
                          setWfSteps((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, approverUserId: e.target.value } : s
                            )
                          )
                        }
                        options={[
                          { label: "Any user with role", value: "" },
                          ...usersList.map((u) => ({
                            label: `${u.fullName} (${getRoleLabel(u.roleKey)})`,
                            value: u.userId,
                          })),
                        ]}
                      />
                    </FormField>
                  </div>

                  <div className="flex items-center justify-between gap-2 sm:col-span-2">
                    <label className="flex items-center gap-1.5 text-xs text-[var(--text)]">
                      <input
                        type="checkbox"
                        checked={step.mandatory}
                        onChange={(e) =>
                          setWfSteps((prev) =>
                            prev.map((s, i) =>
                              i === idx ? { ...s, mandatory: e.target.checked } : s
                            )
                          )
                        }
                      />
                      Mandatory
                    </label>
                    <button
                      type="button"
                      disabled={wfSteps.length <= 1}
                      onClick={() =>
                        setWfSteps((prev) =>
                          prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)
                        )
                      }
                      aria-label={`Remove tier ${idx + 1}`}
                      className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-30"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Modal>
    </div>
  );
}
