"use client";

import * as React from "react";
import {
  AlertTriangle,
  CheckCircle2,
  ClipboardList,
  Clock,
  Edit3,
  Eye,
  FileText,
  Plus,
  RefreshCw,
  RotateCcw,
  Send,
  Trash2,
  Upload,
  Wallet,
  XCircle,
} from "lucide-react";
import {
  apiFetch,
  apiFetchWithMeta,
  ApiClientError,
  extractCollection,
} from "@/lib/api-client";
import { REQUISITION_STATUSES } from "@/lib/contracts/enums";
import { getRoleLabel, hasPermission } from "@/lib/contracts/rbac";
import { addMoney, cmpDecimal, dec, mulMoney, subMoney, sumMoney } from "@/lib/decimal";
import { formatCompactCurrency, formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormField, Input, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState, SuccessBanner } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

interface RequisitionSummary {
  id: string;
  prNumber: string;
  revisionNumber: number;
  requesterId: string;
  requesterName: string;
  requesterEmail: string;
  departmentId: string;
  departmentCode: string;
  departmentName: string;
  warehouseId: string;
  warehouseName: string;
  categoryId?: string | null;
  categoryName?: string | null;
  title: string;
  justification?: string | null;
  requiredDeliveryDate: string;
  currency: string;
  estimatedTotal: string;
  status: string;
  budgetId?: string | null;
  submittedAt?: string | null;
  approvedAt?: string | null;
  createdAt: string;
  updatedAt: string;
}

interface RequisitionLineDetail {
  id: string;
  lineNumber: number;
  productId: string;
  productSku: string;
  productName: string;
  description?: string | null;
  quantity: string;
  unit: string;
  estimatedUnitPrice: string;
  estimatedLineTotal: string;
}

interface ApprovalStepDetail {
  id: string;
  workflowId?: string | null;
  workflowName?: string | null;
  stepOrder: number;
  requiredRoleKey: string;
  assignedApproverId?: string | null;
  assignedApproverName?: string | null;
  actedByUserId?: string | null;
  actedByName?: string | null;
  status: string;
  comments?: string | null;
  actedAt?: string | null;
  createdAt: string;
}

interface DocumentMetadataRecord {
  id: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Checksum: string;
  createdAt: string;
}

interface BudgetRecord {
  id: string;
  departmentId: string;
  departmentCode?: string;
  departmentName?: string;
  fiscalYear: string;
  categoryId?: string | null;
  categoryName?: string | null;
  allocatedAmount: string;
  reservedAmount: string;
  spentAmount: string;
  availableAmount?: string;
}

interface RequisitionDetail extends RequisitionSummary {
  warehouseCode?: string;
  items: RequisitionLineDetail[];
  approvalSteps: ApprovalStepDetail[];
  budget?: BudgetRecord | null;
  documents: DocumentMetadataRecord[];
}

interface ProductRecord {
  id: string;
  sku: string;
  name: string;
  description?: string | null;
  categoryId: string;
  categoryName?: string | null;
  unitOfMeasure: string;
  standardUnitCost: string;
  isActive: boolean;
}

interface DepartmentRecord {
  id: string;
  code: string;
  name: string;
  isActive?: boolean;
}

interface WarehouseRecord {
  id: string;
  code: string;
  name: string;
  isActive?: boolean;
}

interface CategoryRecord {
  id: string;
  code: string;
  name: string;
}

interface LineItemDraft {
  key: string;
  productId: string;
  description: string;
  quantity: string;
  unit: string;
  estimatedUnitPrice: string;
}

interface DocumentDraft {
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Checksum?: string;
}

function defaultDeliveryDate(): string {
  const d = new Date(Date.now() + 14 * 86400_000);
  return d.toISOString().slice(0, 10);
}

async function computeFileSha256(file: File): Promise<string | undefined> {
  if (typeof window === "undefined" || !window.crypto?.subtle) return undefined;
  try {
    const buffer = await file.arrayBuffer();
    const digest = await window.crypto.subtle.digest("SHA-256", buffer);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");
  } catch {
    return undefined;
  }
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function RequisitionsPage() {
  const { user } = useSession();

  const canRead = hasPermission(user.role, "requisitions:read");
  const canCreate = hasPermission(user.role, "requisitions:create");
  const canEdit = hasPermission(user.role, "requisitions:edit");
  const canSubmit = hasPermission(user.role, "requisitions:submit");

  // List state
  const [items, setItems] = React.useState<RequisitionSummary[]>([]);
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const pageSize = 15;
  const [search, setSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [deptFilter, setDeptFilter] = React.useState("");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  // Reference catalogs
  const [products, setProducts] = React.useState<ProductRecord[]>([]);
  const [departments, setDepartments] = React.useState<DepartmentRecord[]>([]);
  const [warehouses, setWarehouses] = React.useState<WarehouseRecord[]>([]);
  const [budgets, setBudgets] = React.useState<BudgetRecord[]>([]);
  const [categories, setCategories] = React.useState<CategoryRecord[]>([]);

  // Create / Edit Modal
  const [formOpen, setFormOpen] = React.useState(false);
  const [editingPrId, setEditingPrId] = React.useState<string | null>(null);
  const [formTitle, setFormTitle] = React.useState("");
  const [formDepartmentId, setFormDepartmentId] = React.useState("");
  const [formWarehouseId, setFormWarehouseId] = React.useState("");
  const [formCategoryId, setFormCategoryId] = React.useState("");
  const [formBudgetId, setFormBudgetId] = React.useState("");
  const [formDeliveryDate, setFormDeliveryDate] = React.useState(defaultDeliveryDate());
  const [formJustification, setFormJustification] = React.useState("");
  const [formItems, setFormItems] = React.useState<LineItemDraft[]>([]);
  const [formDocs, setFormDocs] = React.useState<DocumentDraft[]>([]);
  const [formSaving, setFormSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  // Detail Modal
  const [detailOpen, setDetailOpen] = React.useState(false);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [selectedDetail, setSelectedDetail] = React.useState<RequisitionDetail | null>(null);
  const [actionLoadingId, setActionLoadingId] = React.useState<string | null>(null);

  const loadLookups = React.useCallback(async () => {
    if (!canRead) return;
    try {
      const [prodRes, deptRes, whRes, budgetRes, catRes] = await Promise.all([
        apiFetch<unknown>("/api/v1/products").catch(() => []),
        apiFetch<unknown>("/api/v1/departments?pageSize=100").catch(() => []),
        apiFetch<unknown>("/api/v1/warehouses").catch(() => []),
        apiFetch<unknown>("/api/v1/budgets?pageSize=100").catch(() => []),
        apiFetch<unknown>("/api/v1/categories").catch(() => []),
      ]);
      setProducts(extractCollection<ProductRecord>(prodRes));
      setDepartments(extractCollection<DepartmentRecord>(deptRes));
      setWarehouses(extractCollection<WarehouseRecord>(whRes));
      setBudgets(extractCollection<BudgetRecord>(budgetRes));
      setCategories(extractCollection<CategoryRecord>(catRes));
    } catch {
      // Lookups fail gracefully
    }
  }, [canRead]);

  const loadRequisitions = React.useCallback(async () => {
    if (!canRead) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (search.trim()) params.set("search", search.trim());
      if (statusFilter) params.set("status", statusFilter);
      if (deptFilter) params.set("departmentId", deptFilter);

      const res = await apiFetchWithMeta<RequisitionSummary[]>(
        `/api/v1/requisitions?${params.toString()}`
      );
      setItems(Array.isArray(res.data) ? res.data : []);
      setTotal(res.meta.pagination?.total ?? 0);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Unable to load purchase requisitions."
      );
    } finally {
      setLoading(false);
    }
  }, [canRead, page, pageSize, search, statusFilter, deptFilter]);

  React.useEffect(() => {
    void loadLookups();
  }, [loadLookups]);

  React.useEffect(() => {
    void loadRequisitions();
  }, [loadRequisitions]);

  const productMap = React.useMemo(() => {
    return new Map(products.map((p) => [p.id, p]));
  }, [products]);

  const departmentBudgets = React.useMemo(() => {
    if (!formDepartmentId) return budgets;
    return budgets.filter((b) => b.departmentId === formDepartmentId);
  }, [budgets, formDepartmentId]);

  const matchedPreviewBudget = React.useMemo(() => {
    if (formBudgetId) {
      return budgets.find((b) => b.id === formBudgetId) ?? null;
    }
    if (!formDepartmentId) return null;
    const deptList = budgets.filter((b) => b.departmentId === formDepartmentId);
    if (deptList.length === 0) return null;
    if (formCategoryId) {
      return (
        deptList.find((b) => b.categoryId === formCategoryId) ??
        deptList.find((b) => !b.categoryId) ??
        deptList[0]
      );
    }
    return deptList.find((b) => !b.categoryId) ?? deptList[0];
  }, [budgets, formBudgetId, formDepartmentId, formCategoryId]);

  const formEstimatedTotal = React.useMemo(() => {
    const lineTotals = formItems.map((line) => {
      const q = Number(line.quantity);
      const p = Number(line.estimatedUnitPrice);
      if (!Number.isFinite(q) || !Number.isFinite(p) || q <= 0 || p < 0) {
        return "0.0000";
      }
      return mulMoney(line.quantity, line.estimatedUnitPrice);
    });
    return sumMoney(lineTotals);
  }, [formItems]);

  const matchedBudgetAvailable = React.useMemo(() => {
    if (!matchedPreviewBudget) return null;
    if (matchedPreviewBudget.availableAmount !== undefined) {
      return matchedPreviewBudget.availableAmount;
    }
    return subMoney(
      matchedPreviewBudget.allocatedAmount,
      addMoney(matchedPreviewBudget.reservedAmount, matchedPreviewBudget.spentAmount)
    );
  }, [matchedPreviewBudget]);

  const budgetInsufficient = React.useMemo(() => {
    if (matchedBudgetAvailable === null) return false;
    return cmpDecimal(matchedBudgetAvailable, formEstimatedTotal) < 0;
  }, [matchedBudgetAvailable, formEstimatedTotal]);

  function openCreateModal() {
    setEditingPrId(null);
    setFormError(null);
    setFormTitle("");
    const defaultDept =
      user.role === "DEPARTMENT_MANAGER" && user.departmentId
        ? user.departmentId
        : departments[0]?.id ?? "";
    setFormDepartmentId(defaultDept);
    setFormWarehouseId(warehouses[0]?.id ?? "");
    setFormCategoryId("");
    setFormBudgetId("");
    setFormDeliveryDate(defaultDeliveryDate());
    setFormJustification("");
    const firstProd = products[0];
    setFormItems([
      {
        key: `line-${Date.now()}`,
        productId: firstProd?.id ?? "",
        description: firstProd?.description ?? firstProd?.name ?? "",
        quantity: "1",
        unit: firstProd?.unitOfMeasure ?? "UNIT",
        estimatedUnitPrice: firstProd ? dec(firstProd.standardUnitCost).toFixed(2) : "0.00",
      },
    ]);
    setFormDocs([]);
    setFormOpen(true);
  }

  function openEditModal(detail: RequisitionDetail) {
    setEditingPrId(detail.id);
    setFormError(null);
    setFormTitle(detail.title);
    setFormDepartmentId(detail.departmentId);
    setFormWarehouseId(detail.warehouseId);
    setFormCategoryId(detail.categoryId ?? "");
    setFormBudgetId(detail.budgetId ?? "");
    setFormDeliveryDate(detail.requiredDeliveryDate.slice(0, 10));
    setFormJustification(detail.justification ?? "");
    setFormItems(
      detail.items.map((item) => ({
        key: item.id,
        productId: item.productId,
        description: item.description ?? item.productName,
        quantity: dec(item.quantity).toString(),
        unit: item.unit,
        estimatedUnitPrice: dec(item.estimatedUnitPrice).toFixed(2),
      }))
    );
    setFormDocs([]);
    setDetailOpen(false);
    setFormOpen(true);
  }

  function handleLineProductChange(index: number, productId: string) {
    const product = productMap.get(productId);
    setFormItems((prev) =>
      prev.map((row, idx) =>
        idx === index
          ? {
              ...row,
              productId,
              description: product?.description ?? product?.name ?? row.description,
              unit: product?.unitOfMeasure ?? row.unit,
              estimatedUnitPrice: product
                ? dec(product.standardUnitCost).toFixed(2)
                : row.estimatedUnitPrice,
            }
          : row
      )
    );
  }

  function addLineItem() {
    const prod = products[0];
    setFormItems((prev) => [
      ...prev,
      {
        key: `line-${Date.now()}-${prev.length}`,
        productId: prod?.id ?? "",
        description: prod?.description ?? prod?.name ?? "",
        quantity: "1",
        unit: prod?.unitOfMeasure ?? "UNIT",
        estimatedUnitPrice: prod ? dec(prod.standardUnitCost).toFixed(2) : "0.00",
      },
    ]);
  }

  function removeLineItem(index: number) {
    setFormItems((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  async function handleFileSelect(e: React.ChangeEvent<HTMLInputElement>) {
    const files = Array.from(e.target.files ?? []);
    if (files.length === 0) return;
    const processed = await Promise.all(
      files.map(async (f) => ({
        fileName: f.name,
        mimeType: f.type || "application/octet-stream",
        fileSizeBytes: f.size,
        sha256Checksum: await computeFileSha256(f),
      }))
    );
    setFormDocs((prev) => [...prev, ...processed]);
    e.target.value = "";
  }

  async function handleSaveForm(andSubmit: boolean) {
    setFormError(null);
    if (!formTitle.trim() || !formDepartmentId || !formWarehouseId) {
      setFormError("Title, Department, and Warehouse are required.");
      return;
    }
    if (formItems.length === 0 || formItems.some((i) => !i.productId)) {
      setFormError("Each line item must have a selected product.");
      return;
    }

    setFormSaving(true);
    try {
      const payload = {
        title: formTitle.trim(),
        departmentId: formDepartmentId,
        warehouseId: formWarehouseId,
        categoryId: formCategoryId || null,
        budgetId: formBudgetId || null,
        justification: formJustification.trim() || null,
        requiredDeliveryDate: formDeliveryDate,
        items: formItems.map((i) => ({
          productId: i.productId,
          description: i.description.trim() || null,
          quantity: i.quantity,
          unit: i.unit.trim() || undefined,
          estimatedUnitPrice: i.estimatedUnitPrice,
        })),
        ...(formDocs.length > 0 ? { documents: formDocs } : {}),
      };

      let saved: RequisitionDetail;
      if (editingPrId) {
        saved = await apiFetch<RequisitionDetail>(`/api/v1/requisitions/${editingPrId}`, {
          method: "PATCH",
          json: payload,
        });
        if (andSubmit) {
          saved = await apiFetch<RequisitionDetail>(
            `/api/v1/requisitions/${editingPrId}/${saved.status === "REVISION_REQUESTED" ? "resubmit" : "submit"}`,
            { method: "POST" }
          );
          setBanner(
            `Requisition ${saved.prNumber} updated and submitted for approval (Rev ${saved.revisionNumber}).`
          );
        } else {
          setBanner(`Requisition ${saved.prNumber} updated.`);
        }
      } else {
        saved = await apiFetch<RequisitionDetail>("/api/v1/requisitions", {
          method: "POST",
          json: payload,
        });
        if (andSubmit) {
          saved = await apiFetch<RequisitionDetail>(`/api/v1/requisitions/${saved.id}/submit`, {
            method: "POST",
          });
          setBanner(`Requisition ${saved.prNumber} created and submitted for approval.`);
        } else {
          setBanner(`Draft requisition ${saved.prNumber} created.`);
        }
      }

      setFormOpen(false);
      await Promise.all([loadRequisitions(), loadLookups()]);
      setSelectedDetail(saved);
    } catch (err) {
      setFormError(
        err instanceof ApiClientError ? err.message : "Failed to save purchase requisition."
      );
    } finally {
      setFormSaving(false);
    }
  }

  async function openDetail(id: string) {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const detail = await apiFetch<RequisitionDetail>(`/api/v1/requisitions/${id}`);
      setSelectedDetail(detail);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError ? err.message : "Failed to load requisition details."
      );
    } finally {
      setDetailLoading(false);
    }
  }

  async function handleSubmitOrResubmit(pr: RequisitionSummary, mode: "submit" | "resubmit") {
    setActionLoadingId(pr.id);
    setError(null);
    setDetailError(null);
    try {
      const updated = await apiFetch<RequisitionDetail>(
        `/api/v1/requisitions/${pr.id}/${mode}`,
        { method: "POST" }
      );
      setBanner(
        mode === "resubmit"
          ? `Requisition ${updated.prNumber} (Rev ${updated.revisionNumber}) resubmitted for approval.`
          : `Requisition ${updated.prNumber} submitted for approval and budget reserved.`
      );
      if (selectedDetail?.id === pr.id) {
        setSelectedDetail(updated);
      }
      await Promise.all([loadRequisitions(), loadLookups()]);
    } catch (err) {
      const msg =
        err instanceof ApiClientError ? err.message : `Failed to ${mode} requisition.`;
      if (detailOpen) {
        setDetailError(msg);
      } else {
        setError(msg);
      }
    } finally {
      setActionLoadingId(null);
    }
  }

  const kpiStats = React.useMemo(() => {
    const draftOrRev = items.filter(
      (i) => i.status === "DRAFT" || i.status === "REVISION_REQUESTED"
    ).length;
    const pending = items.filter((i) => i.status === "PENDING_APPROVAL").length;
    const approvedValue = sumMoney(
      items
        .filter((i) => i.status === "APPROVED" || i.status === "RFQ_CREATED" || i.status === "PO_ISSUED")
        .map((i) => i.estimatedTotal)
    );
    return { draftOrRev, pending, approvedValue };
  }, [items]);

  const columns: DataTableColumn<RequisitionSummary>[] = [
    {
      key: "prNumber",
      header: "PR Number",
      render: (row) => (
        <div className="whitespace-nowrap">
          <span className="font-mono text-xs font-semibold text-[var(--primary)]">
            {row.prNumber}
          </span>
          {row.revisionNumber > 1 ? (
            <Badge variant="purple" className="ml-1.5 text-[10px]">
              Rev {row.revisionNumber}
            </Badge>
          ) : null}
        </div>
      ),
    },
    {
      key: "title",
      header: "Requisition",
      render: (row) => (
        <div className="max-w-[200px]">
          <p className="truncate font-medium text-[var(--text)]">{row.title}</p>
          <p className="truncate text-xs text-[var(--text-muted)]">
            By {row.requesterName} · {row.warehouseName}
          </p>
        </div>
      ),
    },
    {
      key: "department",
      header: "Department",
      render: (row) => (
        <div className="max-w-[165px]">
          <p className="truncate text-xs font-medium text-[var(--text)]">
            {row.departmentName}
          </p>
          <p className="font-mono text-[11px] text-[var(--text-subtle)]">{row.departmentCode}</p>
        </div>
      ),
    },
    {
      key: "deliveryDate",
      header: "Required By",
      render: (row) => (
        <span className="whitespace-nowrap font-mono text-xs text-[var(--text-muted)]">
          {formatDate(row.requiredDeliveryDate)}
        </span>
      ),
    },
    {
      key: "estimatedTotal",
      header: "Est. Total",
      align: "right",
      render: (row) => (
        <span className="whitespace-nowrap font-mono text-xs font-semibold tabular-nums text-[var(--text)]">
          {formatCurrency(row.estimatedTotal, row.currency)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => <StatusBadge status={row.status} />,
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (row) => (
        <div
          className="flex items-center justify-end gap-1.5"
          onClick={(e) => e.stopPropagation()}
        >
          <Button
            variant="ghost"
            size="sm"
            onClick={() => void openDetail(row.id)}
            leftIcon={<Eye className="h-3.5 w-3.5" />}
          >
            View
          </Button>
          {canSubmit && row.status === "DRAFT" ? (
            <Button
              variant="primary"
              size="sm"
              loading={actionLoadingId === row.id}
              onClick={() => void handleSubmitOrResubmit(row, "submit")}
              leftIcon={<Send className="h-3.5 w-3.5" />}
            >
              Submit
            </Button>
          ) : null}
          {canSubmit && row.status === "REVISION_REQUESTED" ? (
            <Button
              variant="outline"
              size="sm"
              loading={actionLoadingId === row.id}
              onClick={() => void handleSubmitOrResubmit(row, "resubmit")}
              leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
            >
              Resubmit
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  if (!canRead) {
    return (
      <ErrorState
        title="Access Restricted"
        message={`Your current role (${getRoleLabel(user.role)}) does not have permission to view purchase requisitions.`}
      />
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Purchase Requisitions
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Create multi-line PRs, validate department budgets, and track multi-tier approvals.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            loading={loading}
            onClick={() => void loadRequisitions()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
          {canCreate ? (
            <Button
              variant="primary"
              size="sm"
              onClick={openCreateModal}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              New Purchase Requisition
            </Button>
          ) : null}
        </div>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}
      {error ? <ErrorState message={error} onRetry={() => void loadRequisitions()} /> : null}

      {/* Summary KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="flex items-start justify-between gap-3 pt-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Total Requisitions</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-[var(--text)]">{total}</p>
            </div>
            <div className="shrink-0 rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
              <ClipboardList className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between gap-3 pt-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Draft / Revision</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-[var(--text)]">
                {kpiStats.draftOrRev}
              </p>
            </div>
            <div className="shrink-0 rounded-lg bg-[var(--warning-soft)] p-2 text-[var(--warning)]">
              <Edit3 className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between gap-3 pt-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Pending Approval</p>
              <p className="mt-1 text-2xl font-bold tabular-nums text-[var(--text)]">
                {kpiStats.pending}
              </p>
            </div>
            <div className="shrink-0 rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
              <Clock className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between gap-3 pt-4">
            <div className="min-w-0 flex-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Approved PR Value</p>
              <p
                className="mt-1 truncate text-xl font-bold tabular-nums text-[var(--text)]"
                title={formatCurrency(kpiStats.approvedValue)}
              >
                {formatCompactCurrency(kpiStats.approvedValue)}
              </p>
            </div>
            <div className="shrink-0 rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
              <Wallet className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Table */}
      <DataTable
        columns={columns}
        data={items}
        keyExtractor={(row) => row.id}
        loading={loading}
        error={error}
        onRetry={() => void loadRequisitions()}
        onRowClick={(row) => void openDetail(row.id)}
        searchValue={search}
        onSearchChange={(val) => {
          setPage(1);
          setSearch(val);
        }}
        searchPlaceholder="Search PR number, title..."
        filterSlot={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                setPage(1);
                setStatusFilter(e.target.value);
              }}
              className="w-44"
              options={[
                { label: "All Statuses", value: "" },
                ...REQUISITION_STATUSES.map((s) => ({
                  label: s.replace(/_/g, " "),
                  value: s,
                })),
              ]}
            />
            {user.role !== "DEPARTMENT_MANAGER" ? (
              <Select
                aria-label="Filter by department"
                value={deptFilter}
                onChange={(e) => {
                  setPage(1);
                  setDeptFilter(e.target.value);
                }}
                className="w-48"
                options={[
                  { label: "All Departments", value: "" },
                  ...departments.map((d) => ({ label: `${d.name} (${d.code})`, value: d.id })),
                ]}
              />
            ) : null}
          </div>
        }
        emptyTitle="No purchase requisitions yet"
        emptyDescription="Create your first multi-line purchase requisition to initiate budget checks and approvals."
        emptyAction={
          canCreate ? (
            <Button
              variant="primary"
              size="sm"
              onClick={openCreateModal}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              New Purchase Requisition
            </Button>
          ) : undefined
        }
        pagination={{
          page,
          pageSize,
          total,
          onPageChange: setPage,
        }}
      />

      {/* Create / Edit Requisition Modal */}
      <Modal
        open={formOpen}
        onClose={() => setFormOpen(false)}
        size="xl"
        title={editingPrId ? "Edit Purchase Requisition" : "New Purchase Requisition"}
        description="Specify department, delivery warehouse, multi-line catalog items, and supporting metadata."
        footer={
          <div className="flex w-full flex-wrap items-center justify-between gap-3">
            <div className="text-xs text-[var(--text-muted)]">
              Estimated Total:{" "}
              <span className="font-mono text-sm font-bold text-[var(--text)]">
                {formatCurrency(formEstimatedTotal)}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <Button variant="outline" onClick={() => setFormOpen(false)} disabled={formSaving}>
                Cancel
              </Button>
              <Button
                variant="secondary"
                loading={formSaving}
                onClick={() => void handleSaveForm(false)}
              >
                {editingPrId ? "Save Changes" : "Save as Draft"}
              </Button>
              {canSubmit ? (
                <Button
                  variant="primary"
                  loading={formSaving}
                  onClick={() => void handleSaveForm(true)}
                  leftIcon={<Send className="h-3.5 w-3.5" />}
                >
                  {editingPrId ? "Save & Submit" : "Submit for Approval"}
                </Button>
              ) : null}
            </div>
          </div>
        }
      >
        <div className="space-y-5">
          {formError ? <ErrorState title="Validation Error" message={formError} /> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Requisition Title" required className="sm:col-span-2">
              <Input
                value={formTitle}
                onChange={(e) => setFormTitle(e.target.value)}
                placeholder="e.g., Q3 CNC Bearings & Plant Steel Replenishment"
              />
            </FormField>

            <FormField label="Department" required>
              <Select
                value={formDepartmentId}
                onChange={(e) => {
                  setFormDepartmentId(e.target.value);
                  setFormBudgetId("");
                }}
                disabled={user.role === "DEPARTMENT_MANAGER" && Boolean(user.departmentId)}
                placeholder="Select department"
                options={departments.map((d) => ({
                  label: `${d.name} (${d.code})`,
                  value: d.id,
                }))}
              />
            </FormField>

            <FormField label="Delivery Warehouse" required>
              <Select
                value={formWarehouseId}
                onChange={(e) => setFormWarehouseId(e.target.value)}
                placeholder="Select warehouse"
                options={warehouses.map((w) => ({
                  label: `${w.name} (${w.code})`,
                  value: w.id,
                }))}
              />
            </FormField>

            <FormField label="Primary Category (Optional)">
              <Select
                value={formCategoryId}
                onChange={(e) => setFormCategoryId(e.target.value)}
                options={[
                  { label: "Auto / Mixed Categories", value: "" },
                  ...categories.map((c) => ({ label: `${c.name} (${c.code})`, value: c.id })),
                ]}
              />
            </FormField>

            <FormField label="Required Delivery Date" required>
              <Input
                type="date"
                value={formDeliveryDate}
                onChange={(e) => setFormDeliveryDate(e.target.value)}
              />
            </FormField>

            <FormField label="Budget Ledger (Optional)" className="sm:col-span-2">
              <Select
                value={formBudgetId}
                onChange={(e) => setFormBudgetId(e.target.value)}
                options={[
                  { label: "Auto-match department budget", value: "" },
                  ...departmentBudgets.map((b) => {
                    const avail =
                      b.availableAmount ??
                      subMoney(b.allocatedAmount, addMoney(b.reservedAmount, b.spentAmount));
                    return {
                      label: `${b.departmentName ?? "Dept"} · ${b.fiscalYear}${b.categoryName ? ` (${b.categoryName})` : ""} — Available: ${formatCurrency(avail)}`,
                      value: b.id,
                    };
                  }),
                ]}
              />
            </FormField>
          </div>

          {/* Live Budget Check Preview */}
          {matchedPreviewBudget ? (
            <div
              className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3.5 py-2.5 text-xs ${
                budgetInsufficient
                  ? "border-red-300 bg-[var(--danger-soft)] text-[var(--text)] dark:border-red-900"
                  : "border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text)]"
              }`}
            >
              <div className="flex items-center gap-2">
                {budgetInsufficient ? (
                  <AlertTriangle className="h-4 w-4 text-[var(--danger)]" />
                ) : (
                  <Wallet className="h-4 w-4 text-[var(--success)]" />
                )}
                <span>
                  Matched Budget ({matchedPreviewBudget.fiscalYear}): Available{" "}
                  <strong className="font-mono">
                    {formatCurrency(matchedBudgetAvailable ?? "0")}
                  </strong>{" "}
                  of {formatCurrency(matchedPreviewBudget.allocatedAmount)}
                </span>
              </div>
              {budgetInsufficient ? (
                <span className="font-semibold text-[var(--danger)]">
                  Exceeds available budget by{" "}
                  {formatCurrency(subMoney(formEstimatedTotal, matchedBudgetAvailable ?? "0"))}
                </span>
              ) : (
                <span className="text-[var(--success)] font-medium">Budget sufficient</span>
              )}
            </div>
          ) : formDepartmentId ? (
            <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-[var(--warning-soft)] px-3.5 py-2.5 text-xs text-[var(--text)] dark:border-amber-900/60">
              <AlertTriangle className="h-4 w-4 text-[var(--warning)]" />
              <span>
                No budget ledger found for this department. Saving as draft is allowed, but
                submission requires an active budget.
              </span>
            </div>
          ) : null}

          <FormField label="Business Justification">
            <Textarea
              value={formJustification}
              onChange={(e) => setFormJustification(e.target.value)}
              placeholder="Explain operational need, project code, or urgency..."
              rows={2}
            />
          </FormField>

          {/* Line Items Builder */}
          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Line Items ({formItems.length})
              </h3>
              <Button
                variant="outline"
                size="sm"
                onClick={addLineItem}
                leftIcon={<Plus className="h-3.5 w-3.5" />}
              >
                Add Line Item
              </Button>
            </div>

            <div className="space-y-2">
              {formItems.map((line, idx) => {
                const lineTotal =
                  Number(line.quantity) > 0 && Number(line.estimatedUnitPrice) >= 0
                    ? mulMoney(line.quantity, line.estimatedUnitPrice)
                    : "0.0000";
                return (
                  <div
                    key={line.key}
                    className="grid gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/30 p-3 sm:grid-cols-12 sm:items-end"
                  >
                    <div className="sm:col-span-4">
                      <FormField label={`#${idx + 1} Product`} required>
                        <Select
                          value={line.productId}
                          onChange={(e) => handleLineProductChange(idx, e.target.value)}
                          placeholder="Select product"
                          options={products.map((p) => ({
                            label: `${p.sku} — ${p.name}`,
                            value: p.id,
                          }))}
                        />
                      </FormField>
                    </div>
                    <div className="sm:col-span-3">
                      <FormField label="Description">
                        <Input
                          value={line.description}
                          onChange={(e) =>
                            setFormItems((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, description: e.target.value } : r
                              )
                            )
                          }
                          placeholder="Specification"
                        />
                      </FormField>
                    </div>
                    <div className="sm:col-span-2">
                      <FormField label={`Qty (${line.unit || "UNIT"})`} required>
                        <Input
                          type="number"
                          min="0.0001"
                          step="any"
                          value={line.quantity}
                          onChange={(e) =>
                            setFormItems((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, quantity: e.target.value } : r
                              )
                            )
                          }
                        />
                      </FormField>
                    </div>
                    <div className="sm:col-span-2">
                      <FormField label="Est. Unit Price" required>
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={line.estimatedUnitPrice}
                          onChange={(e) =>
                            setFormItems((prev) =>
                              prev.map((r, i) =>
                                i === idx ? { ...r, estimatedUnitPrice: e.target.value } : r
                              )
                            )
                          }
                        />
                      </FormField>
                    </div>
                    <div className="flex items-center justify-between gap-2 sm:col-span-1 sm:flex-col sm:items-end">
                      <span className="font-mono text-xs font-semibold tabular-nums text-[var(--text)]">
                        {formatCurrency(lineTotal)}
                      </span>
                      <button
                        type="button"
                        onClick={() => removeLineItem(idx)}
                        disabled={formItems.length <= 1}
                        aria-label={`Remove line ${idx + 1}`}
                        className="rounded-md p-1.5 text-[var(--text-muted)] hover:bg-[var(--danger-soft)] hover:text-[var(--danger)] disabled:opacity-30"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {/* Supporting Documents Metadata */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Supporting Documents (Optional)
              </h3>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-md border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1.5 text-xs font-medium text-[var(--text)] hover:bg-[var(--surface-muted)]">
                <Upload className="h-3.5 w-3.5" />
                Attach File Metadata
                <input
                  type="file"
                  multiple
                  className="hidden"
                  onChange={(e) => void handleFileSelect(e)}
                />
              </label>
            </div>
            {formDocs.length > 0 ? (
              <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)] bg-[var(--surface)]">
                {formDocs.map((doc, idx) => (
                  <div
                    key={`${doc.fileName}-${idx}`}
                    className="flex items-center justify-between px-3 py-2 text-xs"
                  >
                    <div className="flex items-center gap-2 truncate">
                      <FileText className="h-3.5 w-3.5 text-[var(--primary)]" />
                      <span className="font-medium text-[var(--text)] truncate">
                        {doc.fileName}
                      </span>
                      <span className="text-[var(--text-subtle)]">
                        ({formatFileSize(doc.fileSizeBytes)})
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setFormDocs((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="text-xs text-[var(--danger)] hover:underline"
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </Modal>

      {/* Requisition Detail & Approval Timeline Modal */}
      <Modal
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        size="xl"
        title={
          selectedDetail
            ? `${selectedDetail.prNumber} (Rev ${selectedDetail.revisionNumber})`
            : "Purchase Requisition Details"
        }
        description={selectedDetail?.title}
        footer={
          selectedDetail ? (
            <div className="flex flex-wrap items-center gap-2">
              {canEdit &&
              (selectedDetail.status === "DRAFT" ||
                selectedDetail.status === "REVISION_REQUESTED") ? (
                <Button
                  variant="outline"
                  onClick={() => openEditModal(selectedDetail)}
                  leftIcon={<Edit3 className="h-3.5 w-3.5" />}
                >
                  Edit PR
                </Button>
              ) : null}
              {canSubmit && selectedDetail.status === "DRAFT" ? (
                <Button
                  variant="primary"
                  loading={actionLoadingId === selectedDetail.id}
                  onClick={() => void handleSubmitOrResubmit(selectedDetail, "submit")}
                  leftIcon={<Send className="h-3.5 w-3.5" />}
                >
                  Submit for Approval
                </Button>
              ) : null}
              {canSubmit && selectedDetail.status === "REVISION_REQUESTED" ? (
                <Button
                  variant="primary"
                  loading={actionLoadingId === selectedDetail.id}
                  onClick={() => void handleSubmitOrResubmit(selectedDetail, "resubmit")}
                  leftIcon={<RotateCcw className="h-3.5 w-3.5" />}
                >
                  Resubmit Revision
                </Button>
              ) : null}
              <Button variant="secondary" onClick={() => setDetailOpen(false)}>
                Close
              </Button>
            </div>
          ) : null
        }
      >
        {detailLoading ? (
          <LoadingState compact message="Loading requisition details..." />
        ) : detailError ? (
          <ErrorState message={detailError} />
        ) : selectedDetail ? (
          <div className="space-y-5">
            {/* Summary Grid */}
            <div className="grid gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 p-4 text-xs sm:grid-cols-3">
              <div>
                <span className="text-[var(--text-subtle)]">Status</span>
                <div className="mt-1">
                  <StatusBadge status={selectedDetail.status} />
                </div>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Department</span>
                <p className="mt-1 font-medium text-[var(--text)]">
                  {selectedDetail.departmentName} ({selectedDetail.departmentCode})
                </p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Delivery Warehouse</span>
                <p className="mt-1 font-medium text-[var(--text)]">
                  {selectedDetail.warehouseName}
                </p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Requester</span>
                <p className="mt-1 font-medium text-[var(--text)]">
                  {selectedDetail.requesterName}
                </p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Required Delivery Date</span>
                <p className="mt-1 font-mono font-medium text-[var(--text)]">
                  {formatDate(selectedDetail.requiredDeliveryDate)}
                </p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Estimated Total</span>
                <p className="mt-1 font-mono text-sm font-bold text-[var(--text)]">
                  {formatCurrency(selectedDetail.estimatedTotal, selectedDetail.currency)}
                </p>
              </div>
              {selectedDetail.justification ? (
                <div className="sm:col-span-3">
                  <span className="text-[var(--text-subtle)]">Justification</span>
                  <p className="mt-1 text-[var(--text)]">{selectedDetail.justification}</p>
                </div>
              ) : null}
            </div>

            {/* Linked Budget */}
            {selectedDetail.budget ? (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] px-4 py-2.5 text-xs">
                <div className="flex items-center gap-2">
                  <Wallet className="h-4 w-4 text-[var(--primary)]" />
                  <span className="font-medium text-[var(--text)]">
                    Linked Budget ({selectedDetail.budget.fiscalYear})
                  </span>
                </div>
                <div className="flex flex-wrap gap-4 font-mono tabular-nums text-[var(--text-muted)]">
                  <span>
                    Allocated: {formatCurrency(selectedDetail.budget.allocatedAmount)}
                  </span>
                  <span>Reserved: {formatCurrency(selectedDetail.budget.reservedAmount)}</span>
                  <span className="font-semibold text-[var(--text)]">
                    Available: {formatCurrency(selectedDetail.budget.availableAmount ?? "0")}
                  </span>
                </div>
              </div>
            ) : null}

            {/* Line Items Table */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Line Items ({selectedDetail.items.length})
              </h4>
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-muted)]">
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Product</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Est. Unit Price</th>
                      <th className="px-3 py-2 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {selectedDetail.items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-2 font-mono text-[var(--text-subtle)]">
                          {item.lineNumber}
                        </td>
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
                          {formatCurrency(item.estimatedUnitPrice, selectedDetail.currency)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                          {formatCurrency(item.estimatedLineTotal, selectedDetail.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Supporting Documents */}
            {selectedDetail.documents.length > 0 ? (
              <div className="space-y-2">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Supporting Documents ({selectedDetail.documents.length})
                </h4>
                <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
                  {selectedDetail.documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-xs"
                    >
                      <div className="flex items-center gap-2">
                        <FileText className="h-3.5 w-3.5 text-[var(--primary)]" />
                        <span className="font-medium text-[var(--text)]">{doc.fileName}</span>
                        <span className="text-[var(--text-subtle)]">
                          ({doc.mimeType} · {formatFileSize(doc.fileSizeBytes)})
                        </span>
                      </div>
                      <span className="font-mono text-[11px] text-[var(--text-subtle)]">
                        SHA256: {doc.sha256Checksum.slice(0, 12)}…
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            {/* Approval Timeline */}
            <div className="space-y-2">
              <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Approval Step History ({selectedDetail.approvalSteps.length})
              </h4>
              {selectedDetail.approvalSteps.length === 0 ? (
                <p className="rounded-lg border border-dashed border-[var(--border)] px-4 py-3 text-xs text-[var(--text-muted)]">
                  No approval steps generated yet. Submit this requisition to trigger workflow
                  routing.
                </p>
              ) : (
                <div className="space-y-2">
                  {selectedDetail.approvalSteps.map((step) => (
                    <div
                      key={step.id}
                      className="flex flex-col justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-2.5 text-xs sm:flex-row sm:items-center"
                    >
                      <div className="flex items-start gap-2.5">
                        <div className="mt-0.5">
                          {step.status === "APPROVED" ? (
                            <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                          ) : step.status === "REJECTED" ? (
                            <XCircle className="h-4 w-4 text-[var(--danger)]" />
                          ) : step.status === "REVISION_REQUESTED" ? (
                            <RotateCcw className="h-4 w-4 text-[var(--warning)]" />
                          ) : (
                            <Clock className="h-4 w-4 text-[var(--text-subtle)]" />
                          )}
                        </div>
                        <div className="space-y-0.5">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-[var(--text)]">
                              Step {step.stepOrder}: {step.requiredRoleKey.replace(/_/g, " ")}
                            </span>
                            <StatusBadge status={step.status} />
                            {step.workflowName ? (
                              <span className="text-[11px] text-[var(--text-subtle)]">
                                ({step.workflowName})
                              </span>
                            ) : null}
                          </div>
                          <p className="text-[var(--text-muted)]">
                            {step.actedByName
                              ? `Decided by ${step.actedByName}`
                              : step.assignedApproverName
                                ? `Assigned to ${step.assignedApproverName}`
                                : `Awaiting ${step.requiredRoleKey.replace(/_/g, " ")}`}
                            {step.comments ? ` — "${step.comments}"` : ""}
                          </p>
                        </div>
                      </div>
                      <span className="shrink-0 font-mono text-[11px] text-[var(--text-subtle)]">
                        {step.actedAt ? formatDateTime(step.actedAt) : formatDateTime(step.createdAt)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
