"use client";

import * as React from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Download,
  Eye,
  FilePlus2,
  GitBranch,
  History,
  Plus,
  RefreshCw,
  Send,
  ShieldCheck,
} from "lucide-react";
import {
  apiFetch,
  apiFetchWithMeta,
  ApiClientError,
  extractCollection,
} from "@/lib/api-client";
import { PO_STATUSES } from "@/lib/contracts/enums";
import { hasPermission } from "@/lib/contracts/rbac";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, Input, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState, SuccessBanner } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

interface PoSummaryRow {
  id: string;
  poNumber: string;
  revisionNumber: number;
  parentPoId: string | null;
  requisitionId: string;
  prNumber: string;
  requisitionTitle: string;
  rfqNumber: string | null;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  warehouseCode: string;
  warehouseName: string;
  currency: string;
  subtotalAmount: string;
  taxAmount: string;
  freightAmount: string;
  additionalCharges: string;
  totalAmount: string;
  expectedDeliveryDate: string;
  status: string;
  approvedAt: string | null;
  issuedAt: string | null;
  createdAt: string;
}

interface PoItemDetail {
  id: string;
  lineNumber: number;
  productId: string;
  productSku: string;
  productName: string;
  hsnSacCode: string | null;
  unitOfMeasure: string;
  quantityOrdered: string;
  quantityReceived: string;
  unit: string;
  unitPrice: string;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

interface PoRevisionRow {
  id: string;
  poNumber: string;
  revisionNumber: number;
  parentPoId: string | null;
  status: string;
  totalAmount: string;
  expectedDeliveryDate: string;
  paymentTerms: string;
  deliveryTerms: string;
  approvedAt: string | null;
  issuedAt: string | null;
  createdAt: string;
}

interface PoDetailPayload {
  id: string;
  poNumber: string;
  revisionNumber: number;
  parentPoId: string | null;
  requisitionId: string;
  rfqId: string | null;
  quotationId: string | null;
  supplierId: string;
  warehouseId: string;
  currency: string;
  subtotalAmount: string;
  taxAmount: string;
  freightAmount: string;
  additionalCharges: string;
  totalAmount: string;
  deliveryTerms: string;
  paymentTerms: string;
  expectedDeliveryDate: string;
  status: string;
  approvedAt: string | null;
  issuedAt: string | null;
  createdAt: string;
  items: PoItemDetail[];
  supplier: {
    id: string;
    supplierCode: string;
    legalName: string;
    tradeName: string | null;
    gstin: string | null;
    email: string;
    phone: string | null;
    verificationStatus: string;
  } | null;
  warehouse: {
    id: string;
    code: string;
    name: string;
    address: Record<string, string>;
  } | null;
  requisition: {
    id: string;
    prNumber: string;
    title: string;
    status: string;
  } | null;
  rfq: {
    id: string;
    rfqNumber: string;
    title: string;
  } | null;
  quotation: {
    id: string;
    quoteNumber: string;
    deliveryLeadDays: number;
    warrantyMonths: number;
  } | null;
  createdByUser: { id: string; fullName: string; email: string } | null;
  approvedByUser: { id: string; fullName: string; email: string } | null;
  revisions: PoRevisionRow[];
}

interface ApprovedPrOption {
  id: string;
  prNumber: string;
  title: string;
  status: string;
}

interface SupplierOption {
  id: string;
  supplierCode: string;
  legalName: string;
  verificationStatus: string;
  paymentTermsDays: number;
}

interface EditableRevisionItem {
  productId: string;
  productSku: string;
  productName: string;
  unit: string;
  quantityOrdered: string;
  unitPrice: string;
  taxRate: string;
}

function num(v: string | number | null | undefined): number {
  const n = typeof v === "string" ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export default function PurchaseOrdersPage() {
  const { user } = useSession();
  const canReadPo = hasPermission(user.role, "po:read");
  const canManagePo = hasPermission(user.role, "po:manage");
  const canApprovePo = hasPermission(user.role, "po:approve");
  const canAcknowledgePo = hasPermission(user.role, "po:acknowledge");
  const isSupplier = user.role === "SUPPLIER";

  const [pos, setPos] = React.useState<PoSummaryRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [page, setPage] = React.useState(1);
  const pageSize = 20;
  const [total, setTotal] = React.useState(0);

  // Detail modal state
  const [detailOpen, setDetailOpen] = React.useState(false);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [detailPo, setDetailPo] = React.useState<PoDetailPayload | null>(null);
  const [actionBusy, setActionBusy] = React.useState<string | null>(null);

  // Revise modal state
  const [reviseOpen, setReviseOpen] = React.useState(false);
  const [revDeliveryTerms, setRevDeliveryTerms] = React.useState("");
  const [revPaymentTerms, setRevPaymentTerms] = React.useState("");
  const [revExpectedDate, setRevExpectedDate] = React.useState("");
  const [revFreight, setRevFreight] = React.useState("0");
  const [revAdditional, setRevAdditional] = React.useState("0");
  const [revReason, setRevReason] = React.useState("");
  const [revItems, setRevItems] = React.useState<EditableRevisionItem[]>([]);
  const [revSaving, setRevSaving] = React.useState(false);
  const [revError, setRevError] = React.useState<string | null>(null);

  // Direct Create PO modal state
  const [createOpen, setCreateOpen] = React.useState(false);
  const [createLoadingDeps, setCreateLoadingDeps] = React.useState(false);
  const [prOptions, setPrOptions] = React.useState<ApprovedPrOption[]>([]);
  const [supplierOptions, setSupplierOptions] = React.useState<SupplierOption[]>([]);
  const [createPrId, setCreatePrId] = React.useState("");
  const [createSupplierId, setCreateSupplierId] = React.useState("");
  const [createDeliveryTerms, setCreateDeliveryTerms] = React.useState(
    "Standard Delivery at Designated Warehouse"
  );
  const [createPaymentTerms, setCreatePaymentTerms] = React.useState("Net 30");
  const [createStatus, setCreateStatus] = React.useState<"DRAFT" | "PENDING_APPROVAL">(
    "PENDING_APPROVAL"
  );
  const [createSaving, setCreateSaving] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (search === debouncedSearch) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, debouncedSearch]);

  const loadPurchaseOrders = React.useCallback(async () => {
    if (!canReadPo) {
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
      if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
      if (statusFilter) params.set("status", statusFilter);

      const { data, meta } = await apiFetchWithMeta<unknown>(
        `/api/v1/purchase-orders?${params.toString()}`
      );
      const list = extractCollection<PoSummaryRow>(data, ["purchaseOrders", "items"]);
      setPos(list);
      setTotal(meta.pagination?.total ?? list.length);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load purchase orders."
      );
    } finally {
      setLoading(false);
    }
  }, [canReadPo, page, pageSize, debouncedSearch, statusFilter]);

  React.useEffect(() => {
    void loadPurchaseOrders();
  }, [loadPurchaseOrders]);

  const openPoDetail = async (poId: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const data = await apiFetch<PoDetailPayload>(`/api/v1/purchase-orders/${poId}`);
      setDetailPo(data);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load Purchase Order details."
      );
      setDetailPo(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const handleLifecycleAction = async (
    poId: string,
    action: "approve" | "issue" | "acknowledge",
    successMsg: string
  ) => {
    setActionBusy(action);
    setDetailError(null);
    try {
      await apiFetch(`/api/v1/purchase-orders/${poId}/${action}`, {
        method: "POST",
        json: {},
      });
      setBanner(successMsg);
      await Promise.all([openPoDetail(poId), loadPurchaseOrders()]);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError
          ? err.message
          : `Failed to ${action} Purchase Order.`
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleDownloadPdf = async (poId: string, poNumber: string, rev: number) => {
    setActionBusy("pdf");
    setDetailError(null);
    try {
      const res = await fetch(`/api/v1/purchase-orders/${poId}/pdf`, {
        method: "GET",
        credentials: "include",
      });
      if (!res.ok) {
        throw new Error(`Failed to generate PO PDF (status ${res.status}).`);
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${poNumber}-rev${rev}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unable to download PO PDF.";
      if (detailOpen) setDetailError(msg);
      else setError(msg);
    } finally {
      setActionBusy(null);
    }
  };

  const openReviseModal = () => {
    if (!detailPo) return;
    setRevDeliveryTerms(detailPo.deliveryTerms);
    setRevPaymentTerms(detailPo.paymentTerms);
    setRevExpectedDate(detailPo.expectedDeliveryDate);
    setRevFreight(String(num(detailPo.freightAmount)));
    setRevAdditional(String(num(detailPo.additionalCharges)));
    setRevReason("");
    setRevItems(
      detailPo.items.map((item) => ({
        productId: item.productId,
        productSku: item.productSku,
        productName: item.productName,
        unit: item.unit,
        quantityOrdered: String(num(item.quantityOrdered)),
        unitPrice: String(num(item.unitPrice)),
        taxRate: String(num(item.taxRate)),
      }))
    );
    setRevError(null);
    setReviseOpen(true);
  };

  const handleSubmitRevision = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detailPo) return;
    setRevSaving(true);
    setRevError(null);
    try {
      const res = await apiFetch<{ purchaseOrder: { id: string; poNumber: string; revisionNumber: number } }>(
        `/api/v1/purchase-orders/${detailPo.id}/revise`,
        {
          method: "POST",
          json: {
            deliveryTerms: revDeliveryTerms.trim() || undefined,
            paymentTerms: revPaymentTerms.trim() || undefined,
            expectedDeliveryDate: revExpectedDate || undefined,
            freightAmount: Number(revFreight || 0),
            additionalCharges: Number(revAdditional || 0),
            reason: revReason.trim() || undefined,
            items:
              revItems.length > 0
                ? revItems.map((item) => ({
                    productId: item.productId,
                    unit: item.unit,
                    quantityOrdered: Number(item.quantityOrdered),
                    unitPrice: Number(item.unitPrice),
                    taxRate: Number(item.taxRate),
                  }))
                : undefined,
          },
        }
      );

      setReviseOpen(false);
      setBanner(
        `Created ${res.purchaseOrder.poNumber} Rev #${res.purchaseOrder.revisionNumber} (Pending Approval).`
      );
      await Promise.all([openPoDetail(res.purchaseOrder.id), loadPurchaseOrders()]);
    } catch (err) {
      setRevError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to create Purchase Order revision."
      );
    } finally {
      setRevSaving(false);
    }
  };

  const openCreatePoModal = async () => {
    setCreateOpen(true);
    setCreateError(null);
    setCreateLoadingDeps(true);
    setCreatePrId("");
    setCreateSupplierId("");
    try {
      const [prsRes, supsRes] = await Promise.all([
        apiFetch<unknown>("/api/v1/requisitions?status=APPROVED&pageSize=100").catch(() => []),
        apiFetch<unknown>("/api/v1/suppliers?pageSize=100").catch(() => []),
      ]);
      const prs = extractCollection<ApprovedPrOption>(prsRes, ["requisitions", "items"]);
      const sups = extractCollection<SupplierOption>(supsRes, ["suppliers", "items"]).filter(
        (s) => s.verificationStatus === "VERIFIED"
      );
      setPrOptions(prs);
      setSupplierOptions(sups);
      if (prs[0]) setCreatePrId(prs[0].id);
      if (sups[0]) {
        setCreateSupplierId(sups[0].id);
        setCreatePaymentTerms(`Net ${sups[0].paymentTermsDays}`);
      }
    } catch {
      setPrOptions([]);
      setSupplierOptions([]);
    } finally {
      setCreateLoadingDeps(false);
    }
  };

  const handleCreateDirectPo = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createPrId || !createSupplierId) {
      setCreateError("Please select both an approved requisition and a verified supplier.");
      return;
    }
    setCreateSaving(true);
    setCreateError(null);
    try {
      const res = await apiFetch<{ purchaseOrder: { id: string; poNumber: string } }>(
        "/api/v1/purchase-orders",
        {
          method: "POST",
          json: {
            requisitionId: createPrId,
            supplierId: createSupplierId,
            deliveryTerms: createDeliveryTerms.trim(),
            paymentTerms: createPaymentTerms.trim(),
            status: createStatus,
          },
        }
      );
      setCreateOpen(false);
      setBanner(`Purchase Order ${res.purchaseOrder.poNumber} created.`);
      await loadPurchaseOrders();
    } catch (err) {
      setCreateError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to create Purchase Order."
      );
    } finally {
      setCreateSaving(false);
    }
  };

  if (!canReadPo) {
    return (
      <ErrorState
        title="Purchase Orders access restricted"
        message="Your assigned role does not have permission to view Purchase Orders."
        action={
          <Link href="/dashboard">
            <Button variant="primary" size="sm">
              Return to Dashboard
            </Button>
          </Link>
        }
      />
    );
  }

  const columns: DataTableColumn<PoSummaryRow>[] = [
    {
      key: "poNumber",
      header: "PO Number",
      render: (po) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-1.5">
            <span className="font-mono text-xs font-semibold text-[var(--text)]">
              {po.poNumber}
            </span>
            <Badge variant="neutral">Rev #{po.revisionNumber}</Badge>
          </div>
          <p className="font-mono text-[11px] text-[var(--text-muted)]">
            PR: {po.prNumber}
            {po.rfqNumber ? ` • ${po.rfqNumber}` : ""}
          </p>
        </div>
      ),
    },
    {
      key: "supplier",
      header: "Supplier",
      render: (po) => (
        <div>
          <p className="text-xs font-medium text-[var(--text)]">{po.supplierName}</p>
          <p className="font-mono text-[11px] text-[var(--text-subtle)]">{po.supplierCode}</p>
        </div>
      ),
    },
    {
      key: "warehouse",
      header: "Delivery Warehouse",
      render: (po) => (
        <div>
          <p className="text-xs font-medium text-[var(--text)]">{po.warehouseName}</p>
          <p className="font-mono text-[11px] text-[var(--text-subtle)]">
            ETA {formatDate(po.expectedDeliveryDate)}
          </p>
        </div>
      ),
    },
    {
      key: "totalAmount",
      header: "Grand Total",
      align: "right",
      render: (po) => (
        <span className="font-semibold tabular-nums text-[var(--text)]">
          {formatCurrency(po.totalAmount, po.currency)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (po) => <StatusBadge status={po.status} />,
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (po) => (
        <div className="flex items-center justify-end gap-1.5">
          <Button
            size="sm"
            variant="outline"
            onClick={(e) => {
              e.stopPropagation();
              void openPoDetail(po.id);
            }}
            leftIcon={<Eye className="h-3.5 w-3.5" />}
          >
            Inspect
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={(e) => {
              e.stopPropagation();
              void handleDownloadPdf(po.id, po.poNumber, po.revisionNumber);
            }}
            leftIcon={<Download className="h-3.5 w-3.5" />}
            aria-label={`Download PDF for ${po.poNumber}`}
          >
            PDF
          </Button>
        </div>
      ),
    },
  ];

  const statusOptions = [
    { label: "All Statuses", value: "" },
    ...PO_STATUSES.map((s) => ({ label: s.replace(/_/g, " "), value: s })),
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Purchase Orders
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Manage formal purchase orders, multi-revision tracking, supplier acknowledgements, and PDF exports.
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
          {!isSupplier ? (
            <Link href="/quotations" className="shrink-0">
              <Button variant="outline" size="sm" className="whitespace-nowrap">
                Compare Quotations
              </Button>
            </Link>
          ) : null}
          {canManagePo && !isSupplier ? (
            <Button
              variant="primary"
              size="sm"
              className="shrink-0 whitespace-nowrap"
              onClick={() => void openCreatePoModal()}
              leftIcon={<Plus className="h-3.5 w-3.5" />}
            >
              Create PO
            </Button>
          ) : null}
          <Button
            variant="secondary"
            size="sm"
            className="shrink-0 whitespace-nowrap"
            onClick={() => void loadPurchaseOrders()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}

      <DataTable
        columns={columns}
        data={pos}
        keyExtractor={(row) => row.id}
        loading={loading}
        error={error}
        onRetry={() => void loadPurchaseOrders()}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search PO #, supplier, PR #, warehouse..."
        filterSlot={
          <div className="w-48">
            <Select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              options={statusOptions}
            />
          </div>
        }
        onRowClick={(po) => void openPoDetail(po.id)}
        pagination={{
          page,
          pageSize,
          total,
          onPageChange: setPage,
        }}
        emptyTitle="No purchase orders found"
        emptyDescription={
          isSupplier
            ? "Issued purchase orders assigned to your supplier account will appear here."
            : "Award a supplier quotation or create a PO from an approved requisition."
        }
      />

      {/* PO Detail Modal */}
      <Modal
        open={detailOpen}
        onClose={() => !actionBusy && setDetailOpen(false)}
        title={
          detailPo
            ? `${detailPo.poNumber} (Revision #${detailPo.revisionNumber})`
            : "Purchase Order Details"
        }
        description={
          detailPo
            ? `Created ${formatDateTime(detailPo.createdAt)} • Expected Delivery ${formatDate(detailPo.expectedDeliveryDate)}`
            : undefined
        }
        size="xl"
        footer={
          detailPo ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <Button
                variant="outline"
                size="sm"
                loading={actionBusy === "pdf"}
                onClick={() =>
                  void handleDownloadPdf(
                    detailPo.id,
                    detailPo.poNumber,
                    detailPo.revisionNumber
                  )
                }
                leftIcon={<Download className="h-3.5 w-3.5" />}
              >
                Download PO PDF
              </Button>
              <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
                {canManagePo &&
                !isSupplier &&
                detailPo.status !== "CANCELLED" &&
                detailPo.status !== "CLOSED" &&
                detailPo.status !== "RECEIVED" ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={openReviseModal}
                    leftIcon={<GitBranch className="h-3.5 w-3.5" />}
                  >
                    Revise PO
                  </Button>
                ) : null}

                {canApprovePo &&
                (detailPo.status === "DRAFT" || detailPo.status === "PENDING_APPROVAL") ? (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={actionBusy === "approve"}
                    onClick={() =>
                      void handleLifecycleAction(
                        detailPo.id,
                        "approve",
                        `Purchase Order ${detailPo.poNumber} approved.`
                      )
                    }
                    leftIcon={<ShieldCheck className="h-3.5 w-3.5" />}
                  >
                    Approve PO
                  </Button>
                ) : null}

                {canManagePo && !isSupplier && detailPo.status === "APPROVED" ? (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={actionBusy === "issue"}
                    onClick={() =>
                      void handleLifecycleAction(
                        detailPo.id,
                        "issue",
                        `Purchase Order ${detailPo.poNumber} issued to supplier.`
                      )
                    }
                    leftIcon={<Send className="h-3.5 w-3.5" />}
                  >
                    Issue to Supplier
                  </Button>
                ) : null}

                {canAcknowledgePo && isSupplier && detailPo.status === "ISSUED" ? (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={actionBusy === "acknowledge"}
                    onClick={() =>
                      void handleLifecycleAction(
                        detailPo.id,
                        "acknowledge",
                        `Purchase Order ${detailPo.poNumber} acknowledged.`
                      )
                    }
                    leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                  >
                    Acknowledge PO
                  </Button>
                ) : !isSupplier && detailPo.status === "ISSUED" ? (
                  <Badge variant="info">Awaiting Supplier Acknowledgement</Badge>
                ) : null}

                <Button variant="secondary" size="sm" onClick={() => setDetailOpen(false)}>
                  Close
                </Button>
              </div>
            </div>
          ) : undefined
        }
      >
        {detailLoading ? (
          <LoadingState compact message="Loading purchase order details..." />
        ) : detailError && !detailPo ? (
          <ErrorState message={detailError} />
        ) : detailPo ? (
          <div className="space-y-5">
            {detailError ? <ErrorState message={detailError} /> : null}

            {/* Status & Reference Row */}
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-4 py-3">
              <div className="flex shrink-0 flex-wrap items-center gap-2 sm:flex-nowrap">
                <StatusBadge status={detailPo.status} />
                {detailPo.requisition ? (
                  <Badge variant="neutral">PR: {detailPo.requisition.prNumber}</Badge>
                ) : null}
                {detailPo.rfq ? (
                  <Badge variant="info">RFQ: {detailPo.rfq.rfqNumber}</Badge>
                ) : null}
                {detailPo.quotation ? (
                  <Badge variant="purple">Quote: {detailPo.quotation.quoteNumber}</Badge>
                ) : null}
              </div>
              <div className="text-right">
                <p className="text-xs text-[var(--text-muted)]">Grand Total</p>
                <p className="text-lg font-bold tabular-nums text-[var(--text)]">
                  {formatCurrency(detailPo.totalAmount, detailPo.currency)}
                </p>
              </div>
            </div>

            {/* Supplier & Warehouse Cards */}
            <div className="grid gap-4 sm:grid-cols-2">
              <Card>
                <CardHeader className="py-3">
                  <CardTitle className="text-sm">Vendor / Supplier</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 text-xs">
                  <p className="font-semibold text-[var(--text)]">
                    {detailPo.supplier?.legalName ?? "—"}
                  </p>
                  <p className="font-mono text-[var(--text-muted)]">
                    {detailPo.supplier?.supplierCode}
                    {detailPo.supplier?.gstin ? ` • GSTIN ${detailPo.supplier.gstin}` : ""}
                  </p>
                  <p className="text-[var(--text-muted)]">{detailPo.supplier?.email}</p>
                </CardContent>
              </Card>

              <Card>
                <CardHeader className="py-3">
                  <CardTitle className="text-sm">Delivery & Commercial Terms</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 text-xs">
                  <p className="font-semibold text-[var(--text)]">
                    {detailPo.warehouse?.name} ({detailPo.warehouse?.code})
                  </p>
                  <p className="text-[var(--text-muted)]">
                    Payment: <strong className="text-[var(--text)]">{detailPo.paymentTerms}</strong>
                  </p>
                  <p className="text-[var(--text-muted)]">
                    Delivery: <strong className="text-[var(--text)]">{detailPo.deliveryTerms}</strong>
                  </p>
                </CardContent>
              </Card>
            </div>

            {/* Itemized Breakdown */}
            <div className="overflow-hidden rounded-xl border border-[var(--border)]">
              <div className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                Itemized Line Breakdown
              </div>
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] text-[var(--text-muted)]">
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">SKU / Product</th>
                      <th className="px-3 py-2 text-right">Ordered</th>
                      <th className="px-3 py-2 text-right">Received</th>
                      <th className="px-3 py-2 text-right">Unit Price</th>
                      <th className="px-3 py-2 text-right">Tax</th>
                      <th className="px-3 py-2 text-right">Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {detailPo.items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-2.5 tabular-nums">{item.lineNumber}</td>
                        <td className="px-3 py-2.5">
                          <p className="font-mono font-semibold text-[var(--text)]">
                            {item.productSku}
                          </p>
                          <p className="text-[var(--text-muted)]">{item.productName}</p>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {num(item.quantityOrdered)} {item.unit}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--text-muted)]">
                          {num(item.quantityReceived)} {item.unit}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {formatCurrency(item.unitPrice, detailPo.currency)}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums text-[var(--text-muted)]">
                          {formatCurrency(item.taxAmount, detailPo.currency)} ({num(item.taxRate).toFixed(1)}%)
                        </td>
                        <td className="px-3 py-2.5 text-right font-semibold tabular-nums">
                          {formatCurrency(item.lineTotal, detailPo.currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="grid gap-1 border-t border-[var(--border)] bg-[var(--surface-muted)]/30 px-4 py-3 text-xs sm:justify-end">
                <div className="flex justify-between gap-12">
                  <span className="text-[var(--text-muted)]">Subtotal:</span>
                  <span className="tabular-nums">{formatCurrency(detailPo.subtotalAmount, detailPo.currency)}</span>
                </div>
                <div className="flex justify-between gap-12">
                  <span className="text-[var(--text-muted)]">Tax (GST):</span>
                  <span className="tabular-nums">{formatCurrency(detailPo.taxAmount, detailPo.currency)}</span>
                </div>
                <div className="flex justify-between gap-12">
                  <span className="text-[var(--text-muted)]">Freight:</span>
                  <span className="tabular-nums">{formatCurrency(detailPo.freightAmount, detailPo.currency)}</span>
                </div>
                <div className="flex justify-between gap-12">
                  <span className="text-[var(--text-muted)]">Additional Charges:</span>
                  <span className="tabular-nums">{formatCurrency(detailPo.additionalCharges, detailPo.currency)}</span>
                </div>
                <div className="mt-1 flex justify-between gap-12 border-t border-[var(--border)] pt-1.5 text-sm font-bold text-[var(--text)]">
                  <span>Grand Total:</span>
                  <span className="tabular-nums">{formatCurrency(detailPo.totalAmount, detailPo.currency)}</span>
                </div>
              </div>
            </div>

            {/* Authorization & Audit Metadata */}
            <div className="grid gap-3 rounded-lg border border-[var(--border)] p-3 text-xs sm:grid-cols-3">
              <div>
                <p className="text-[var(--text-muted)]">Prepared By</p>
                <p className="font-medium text-[var(--text)]">
                  {detailPo.createdByUser?.fullName ?? "—"}
                </p>
              </div>
              <div>
                <p className="text-[var(--text-muted)]">Approved By</p>
                <p className="font-medium text-[var(--text)]">
                  {detailPo.approvedByUser
                    ? `${detailPo.approvedByUser.fullName} (${formatDate(detailPo.approvedAt)})`
                    : "Pending"}
                </p>
              </div>
              <div>
                <p className="text-[var(--text-muted)]">Issued At</p>
                <p className="font-medium text-[var(--text)]">
                  {detailPo.issuedAt ? formatDateTime(detailPo.issuedAt) : "Not yet issued"}
                </p>
              </div>
            </div>

            {/* Revision History */}
            {detailPo.revisions.length > 0 ? (
              <div className="overflow-hidden rounded-xl border border-[var(--border)]">
                <div className="flex items-center gap-2 border-b border-[var(--border)] bg-[var(--surface-muted)]/60 px-4 py-2.5 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  <History className="h-3.5 w-3.5" />
                  Revision History ({detailPo.revisions.length})
                </div>
                <div className="divide-y divide-[var(--border)] text-xs">
                  {detailPo.revisions.map((rev) => (
                    <div
                      key={rev.id}
                      className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5"
                    >
                      <div className="flex items-center gap-2">
                        <Badge variant={rev.id === detailPo.id ? "info" : "neutral"}>
                          Rev #{rev.revisionNumber}
                        </Badge>
                        <StatusBadge status={rev.status} />
                        <span className="text-[var(--text-muted)]">
                          {formatDateTime(rev.createdAt)}
                        </span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-semibold tabular-nums">
                          {formatCurrency(rev.totalAmount, detailPo.currency)}
                        </span>
                        {rev.id !== detailPo.id ? (
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void openPoDetail(rev.id)}
                          >
                            View Rev #{rev.revisionNumber}
                          </Button>
                        ) : (
                          <span className="text-[11px] font-medium text-[var(--primary)]">
                            Viewing
                          </span>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* Revise PO Modal */}
      <Modal
        open={reviseOpen}
        onClose={() => !revSaving && setReviseOpen(false)}
        title={
          detailPo
            ? `Revise ${detailPo.poNumber} (Creates Rev #${
                Math.max(...detailPo.revisions.map((r) => r.revisionNumber), detailPo.revisionNumber) + 1
              })`
            : "Revise Purchase Order"
        }
        description="Creates a new revision while preserving the prior revision for audit compliance."
        size="lg"
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setReviseOpen(false)}
              disabled={revSaving}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="revise-po-form"
              variant="primary"
              loading={revSaving}
              leftIcon={<GitBranch className="h-4 w-4" />}
            >
              Create Revision
            </Button>
          </>
        }
      >
        <form id="revise-po-form" onSubmit={handleSubmitRevision} className="space-y-4">
          {revError ? <ErrorState title="Revision failed" message={revError} /> : null}

          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="Expected Delivery" htmlFor="rev-date">
              <Input
                id="rev-date"
                type="date"
                value={revExpectedDate}
                onChange={(e) => setRevExpectedDate(e.target.value)}
              />
            </FormField>
            <FormField label="Freight Amount" htmlFor="rev-freight">
              <Input
                id="rev-freight"
                type="number"
                min="0"
                step="0.01"
                value={revFreight}
                onChange={(e) => setRevFreight(e.target.value)}
              />
            </FormField>
            <FormField label="Additional Charges" htmlFor="rev-additional">
              <Input
                id="rev-additional"
                type="number"
                min="0"
                step="0.01"
                value={revAdditional}
                onChange={(e) => setRevAdditional(e.target.value)}
              />
            </FormField>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="Payment Terms" htmlFor="rev-payment">
              <Input
                id="rev-payment"
                value={revPaymentTerms}
                onChange={(e) => setRevPaymentTerms(e.target.value)}
              />
            </FormField>
            <FormField label="Delivery Terms" htmlFor="rev-delivery">
              <Input
                id="rev-delivery"
                value={revDeliveryTerms}
                onChange={(e) => setRevDeliveryTerms(e.target.value)}
              />
            </FormField>
          </div>

          {revItems.length > 0 ? (
            <div className="space-y-2">
              <p className="text-xs font-medium text-[var(--text)]">Line Items</p>
              <div className="space-y-2 rounded-lg border border-[var(--border)] p-3">
                {revItems.map((item, idx) => (
                  <div
                    key={item.productId}
                    className="grid items-end gap-2 sm:grid-cols-12"
                  >
                    <div className="sm:col-span-5">
                      <p className="font-mono text-xs font-semibold">{item.productSku}</p>
                      <p className="truncate text-xs text-[var(--text-muted)]">
                        {item.productName}
                      </p>
                    </div>
                    <div className="sm:col-span-2">
                      <FormField label="Qty">
                        <Input
                          type="number"
                          min="0.0001"
                          step="any"
                          value={item.quantityOrdered}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRevItems((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, quantityOrdered: val } : r))
                            );
                          }}
                        />
                      </FormField>
                    </div>
                    <div className="sm:col-span-3">
                      <FormField label="Unit Price">
                        <Input
                          type="number"
                          min="0"
                          step="0.01"
                          value={item.unitPrice}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRevItems((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, unitPrice: val } : r))
                            );
                          }}
                        />
                      </FormField>
                    </div>
                    <div className="sm:col-span-2">
                      <FormField label="Tax %">
                        <Input
                          type="number"
                          min="0"
                          max="100"
                          step="0.1"
                          value={item.taxRate}
                          onChange={(e) => {
                            const val = e.target.value;
                            setRevItems((prev) =>
                              prev.map((r, i) => (i === idx ? { ...r, taxRate: val } : r))
                            );
                          }}
                        />
                      </FormField>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          ) : null}

          <FormField label="Revision Reason" htmlFor="rev-reason">
            <Textarea
              id="rev-reason"
              value={revReason}
              onChange={(e) => setRevReason(e.target.value)}
              placeholder="Explain quantity, price, or schedule adjustment..."
            />
          </FormField>
        </form>
      </Modal>

      {/* Create Direct PO Modal */}
      <Modal
        open={createOpen}
        onClose={() => !createSaving && setCreateOpen(false)}
        title="Create Purchase Order from Approved Requisition"
        description="Generates a Purchase Order directly from an approved PR and verified supplier."
        size="md"
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setCreateOpen(false)}
              disabled={createSaving}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-po-form"
              variant="primary"
              loading={createSaving}
              disabled={createLoadingDeps}
              leftIcon={<FilePlus2 className="h-4 w-4" />}
            >
              Create PO
            </Button>
          </>
        }
      >
        {createLoadingDeps ? (
          <LoadingState compact message="Loading approved requisitions and verified suppliers..." />
        ) : (
        <form id="create-po-form" onSubmit={handleCreateDirectPo} className="space-y-4">
          {createError ? <ErrorState title="Create PO failed" message={createError} /> : null}

          <FormField label="Approved Requisition" htmlFor="create-po-pr" required>
            <Select
              id="create-po-pr"
              required
              value={createPrId}
              onChange={(e) => setCreatePrId(e.target.value)}
              placeholder={
                prOptions.length === 0 ? "No approved PRs available" : "Select requisition..."
              }
              options={prOptions.map((p) => ({
                value: p.id,
                label: `${p.prNumber} — ${p.title}`,
              }))}
            />
          </FormField>

          <FormField label="Verified Supplier" htmlFor="create-po-sup" required>
            <Select
              id="create-po-sup"
              required
              value={createSupplierId}
              onChange={(e) => {
                const supId = e.target.value;
                setCreateSupplierId(supId);
                const found = supplierOptions.find((s) => s.id === supId);
                if (found) setCreatePaymentTerms(`Net ${found.paymentTermsDays}`);
              }}
              placeholder={
                supplierOptions.length === 0 ? "No verified suppliers" : "Select supplier..."
              }
              options={supplierOptions.map((s) => ({
                value: s.id,
                label: `${s.legalName} (${s.supplierCode})`,
              }))}
            />
          </FormField>

          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="Initial Status" htmlFor="create-po-status">
              <Select
                id="create-po-status"
                value={createStatus}
                onChange={(e) =>
                  setCreateStatus(e.target.value as "DRAFT" | "PENDING_APPROVAL")
                }
                options={[
                  { label: "Pending Approval", value: "PENDING_APPROVAL" },
                  { label: "Draft", value: "DRAFT" },
                ]}
              />
            </FormField>
            <FormField label="Payment Terms" htmlFor="create-po-pay">
              <Input
                id="create-po-pay"
                value={createPaymentTerms}
                onChange={(e) => setCreatePaymentTerms(e.target.value)}
              />
            </FormField>
          </div>

          <FormField label="Delivery Terms" htmlFor="create-po-del">
            <Input
              id="create-po-del"
              value={createDeliveryTerms}
              onChange={(e) => setCreateDeliveryTerms(e.target.value)}
            />
          </FormField>
        </form>
        )}
      </Modal>
    </div>
  );
}
