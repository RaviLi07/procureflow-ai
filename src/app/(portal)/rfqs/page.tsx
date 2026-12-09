"use client";

import * as React from "react";
import Link from "next/link";
import {
  ArrowUpRight,
  CheckSquare,
  Clock,
  FileSpreadsheet,
  FileText,
  Plus,
  RefreshCw,
  Send,
  Upload,
} from "lucide-react";
import {
  ApiClientError,
  apiFetch,
  apiFetchWithMeta,
  extractCollection,
} from "@/lib/api-client";
import { RFQ_STATUSES } from "@/lib/contracts/enums";
import { hasPermission } from "@/lib/contracts/rbac";
import { calcLineTax, sumMoney } from "@/lib/decimal";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormField, Input, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import {
  EmptyState,
  ErrorState,
  LoadingState,
  SuccessBanner,
} from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

interface RfqInviteSummary {
  rfqId?: string;
  supplierId: string;
  supplierCode: string;
  supplierName?: string;
  legalName?: string;
  email?: string;
  performanceScore?: string | number;
  responseStatus: string;
  invitedAt?: string;
}

interface RfqRecord {
  id: string;
  rfqNumber: string;
  requisitionId: string;
  prNumber?: string;
  requisitionTitle?: string;
  currency?: string;
  estimatedTotal?: string | number;
  requiredDeliveryDate?: string;
  title: string;
  notes?: string | null;
  submissionDeadline: string;
  status: string;
  invitedSupplierCount?: number;
  quotedCount?: number;
  invitedSuppliers?: RfqInviteSummary[];
  createdAt: string;
}

interface RequisitionOption {
  id: string;
  prNumber: string;
  title: string;
  currency: string;
  estimatedTotal: string | number;
  requiredDeliveryDate: string;
  status: string;
}

interface VerifiedSupplierOption {
  id: string;
  supplierCode: string;
  legalName: string;
  categories: string[];
  paymentTermsDays: number;
  performanceScore: string | number;
  verificationStatus: string;
}

interface RfqRequisitionItem {
  id: string;
  lineNumber: number;
  productId: string;
  sku: string;
  productName: string;
  defaultTaxRate: string | number;
  description?: string | null;
  quantity: string | number;
  unit: string;
  estimatedUnitPrice: string | number;
  estimatedLineTotal: string | number;
}

interface RfqQuotationRecord {
  id: string;
  quoteNumber: string;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  currency: string;
  subtotalAmount: string;
  taxAmount: string;
  freightAmount: string;
  additionalCharges: string;
  totalLandedCost: string;
  deliveryLeadDays: number;
  paymentTerms: string;
  warrantyMonths: number;
  validUntil: string;
  status: string;
  submittedAt: string;
}

interface RfqDetailRecord extends RfqRecord {
  requisition?: RequisitionOption | null;
  items: RfqRequisitionItem[];
  invitedSuppliers: RfqInviteSummary[];
  quotations: RfqQuotationRecord[];
}

interface QuoteLineDraft {
  requisitionItemId: string;
  productId: string;
  sku: string;
  productName: string;
  unit: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
}

function safeCalcLine(quantity: string, unitPrice: string, taxRate: string) {
  try {
    return calcLineTax(quantity || "0", unitPrice || "0", taxRate || "0");
  } catch {
    return { subtotal: "0.0000", taxAmount: "0.0000", lineTotal: "0.0000" };
  }
}

function defaultDeadlineValue(): string {
  const d = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 16);
}

function defaultValidUntilValue(): string {
  const d = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

export default function RfqsPage() {
  const { user } = useSession();

  const canRead = hasPermission(user.role, "rfqs:read");
  const canManage = hasPermission(user.role, "rfqs:manage");
  const canUploadQuote =
    hasPermission(user.role, "quotations:compare") || hasPermission(user.role, "rfqs:manage");
  const canCompare =
    hasPermission(user.role, "quotations:compare") || hasPermission(user.role, "quotations:read");

  const [rfqsList, setRfqsList] = React.useState<RfqRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [page, setPage] = React.useState(1);
  const pageSize = 20;
  const [total, setTotal] = React.useState(0);

  // Create RFQ Modal state
  const [createOpen, setCreateOpen] = React.useState(false);
  const [createLoadingDeps, setCreateLoadingDeps] = React.useState(false);
  const [createSaving, setCreateSaving] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [approvedPrs, setApprovedPrs] = React.useState<RequisitionOption[]>([]);
  const [verifiedSuppliers, setVerifiedSuppliers] = React.useState<VerifiedSupplierOption[]>([]);
  const [selectedPrId, setSelectedPrId] = React.useState("");
  const [rfqTitle, setRfqTitle] = React.useState("");
  const [rfqDeadline, setRfqDeadline] = React.useState(defaultDeadlineValue);
  const [rfqNotes, setRfqNotes] = React.useState("");
  const [selectedSupplierIds, setSelectedSupplierIds] = React.useState<string[]>([]);

  // Detail Modal state
  const [detailOpen, setDetailOpen] = React.useState(false);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [selectedRfq, setSelectedRfq] = React.useState<RfqDetailRecord | null>(null);
  const [publishingId, setPublishingId] = React.useState<string | null>(null);

  // Upload Quotation Modal state
  const [quoteModalOpen, setQuoteModalOpen] = React.useState(false);
  const [quoteSupplierId, setQuoteSupplierId] = React.useState("");
  const [quoteLines, setQuoteLines] = React.useState<QuoteLineDraft[]>([]);
  const [quoteFreight, setQuoteFreight] = React.useState("0");
  const [quoteCharges, setQuoteCharges] = React.useState("0");
  const [quoteLeadDays, setQuoteLeadDays] = React.useState("7");
  const [quotePaymentTerms, setQuotePaymentTerms] = React.useState("Net 30 Days");
  const [quoteWarranty, setQuoteWarranty] = React.useState("12");
  const [quoteValidUntil, setQuoteValidUntil] = React.useState(defaultValidUntilValue);
  const [quoteNotes, setQuoteNotes] = React.useState("");
  const [quoteSaving, setQuoteSaving] = React.useState(false);
  const [quoteError, setQuoteError] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (search === debouncedSearch) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, debouncedSearch]);

  const loadRfqs = React.useCallback(async () => {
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
      if (debouncedSearch.trim()) params.set("search", debouncedSearch.trim());
      if (statusFilter) params.set("status", statusFilter);

      const { data, meta } = await apiFetchWithMeta<unknown>(
        `/api/v1/rfqs?${params.toString()}`
      );
      const list = extractCollection<RfqRecord>(data, ["rfqs", "items"]);
      setRfqsList(list);
      setTotal(meta.pagination?.total ?? list.length);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Unable to load RFQs.");
    } finally {
      setLoading(false);
    }
  }, [canRead, page, pageSize, debouncedSearch, statusFilter]);

  React.useEffect(() => {
    void loadRfqs();
  }, [loadRfqs]);

  async function openCreateModal() {
    setCreateOpen(true);
    setCreateError(null);
    setSelectedPrId("");
    setRfqTitle("");
    setRfqDeadline(defaultDeadlineValue());
    setRfqNotes("");
    setSelectedSupplierIds([]);
    setCreateLoadingDeps(true);

    try {
      const [prsRes, supsRes] = await Promise.all([
        apiFetch<unknown>("/api/v1/requisitions?status=APPROVED&pageSize=100").catch((err) => {
          if (err instanceof ApiClientError && err.status === 404) return [];
          throw err;
        }),
        apiFetch<unknown>("/api/v1/suppliers?verificationStatus=VERIFIED&pageSize=100"),
      ]);
      const prs = extractCollection<RequisitionOption>(prsRes, ["requisitions", "items"]).filter(
        (pr) => pr.status === "APPROVED"
      );
      const sups = extractCollection<VerifiedSupplierOption>(supsRes, ["suppliers", "items"]);
      setApprovedPrs(prs);
      setVerifiedSuppliers(sups);
    } catch (err) {
      setCreateError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load approved requisitions or verified suppliers."
      );
    } finally {
      setCreateLoadingDeps(false);
    }
  }

  function toggleSupplierSelection(id: string) {
    setSelectedSupplierIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]
    );
  }

  async function handleCreateRfq(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedPrId) {
      setCreateError("Select an APPROVED purchase requisition.");
      return;
    }
    if (selectedSupplierIds.length === 0) {
      setCreateError("Select at least one VERIFIED supplier to invite.");
      return;
    }
    setCreateSaving(true);
    setCreateError(null);
    try {
      const created = await apiFetch<RfqRecord>("/api/v1/rfqs", {
        method: "POST",
        json: {
          requisitionId: selectedPrId,
          ...(rfqTitle.trim() ? { title: rfqTitle.trim() } : {}),
          ...(rfqNotes.trim() ? { notes: rfqNotes.trim() } : {}),
          submissionDeadline: new Date(rfqDeadline).toISOString(),
          supplierIds: selectedSupplierIds,
        },
      });
      setCreateOpen(false);
      setBanner(
        `RFQ ${created.rfqNumber} created in DRAFT status and PR transitioned to RFQ_CREATED.`
      );
      await loadRfqs();
    } catch (err) {
      setCreateError(err instanceof ApiClientError ? err.message : "Failed to create RFQ.");
    } finally {
      setCreateSaving(false);
    }
  }

  async function openRfqDetail(rfqId: string) {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const detail = await apiFetch<RfqDetailRecord>(`/api/v1/rfqs/${rfqId}`);
      setSelectedRfq(detail);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError ? err.message : "Unable to load RFQ details."
      );
    } finally {
      setDetailLoading(false);
    }
  }

  async function handlePublishRfq(rfqId: string) {
    setPublishingId(rfqId);
    setDetailError(null);
    try {
      const updated = await apiFetch<RfqRecord>(`/api/v1/rfqs/${rfqId}/publish`, {
        method: "POST",
      });
      setBanner(
        `RFQ ${updated.rfqNumber} published. Invited supplier portal users have been notified.`
      );
      await loadRfqs();
      if (selectedRfq && selectedRfq.id === rfqId) {
        await openRfqDetail(rfqId);
      }
    } catch (err) {
      const msg = err instanceof ApiClientError ? err.message : "Failed to publish RFQ.";
      if (detailOpen) {
        setDetailError(msg);
      } else {
        setError(msg);
      }
    } finally {
      setPublishingId(null);
    }
  }

  function openUploadQuoteModal(rfq: RfqDetailRecord, presetSupplierId?: string) {
    setQuoteSupplierId(
      presetSupplierId ?? rfq.invitedSuppliers?.[0]?.supplierId ?? ""
    );
    setQuoteLines(
      (rfq.items ?? []).map((item) => ({
        requisitionItemId: item.id,
        productId: item.productId,
        sku: item.sku,
        productName: item.productName,
        unit: item.unit,
        quantity: String(item.quantity),
        unitPrice: String(item.estimatedUnitPrice ?? "0"),
        taxRate: String(item.defaultTaxRate ?? "18"),
      }))
    );
    setQuoteFreight("0");
    setQuoteCharges("0");
    setQuoteLeadDays("7");
    setQuotePaymentTerms("Net 30 Days");
    setQuoteWarranty("12");
    setQuoteValidUntil(defaultValidUntilValue());
    setQuoteNotes("");
    setQuoteError(null);
    setQuoteModalOpen(true);
  }

  const quotePreviewTotals = React.useMemo(() => {
    const computed = quoteLines.map((line) =>
      safeCalcLine(line.quantity, line.unitPrice, line.taxRate)
    );
    const subtotal = sumMoney(computed.map((c) => c.subtotal));
    const tax = sumMoney(computed.map((c) => c.taxAmount));
    let totalLanded = "0.0000";
    try {
      totalLanded = sumMoney([subtotal, tax, quoteFreight || "0", quoteCharges || "0"]);
    } catch {
      totalLanded = sumMoney([subtotal, tax]);
    }
    return { subtotal, tax, totalLanded };
  }, [quoteLines, quoteFreight, quoteCharges]);

  async function handleQuoteSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedRfq) return;
    if (!quoteSupplierId) {
      setQuoteError("Select an invited supplier.");
      return;
    }
    setQuoteSaving(true);
    setQuoteError(null);
    try {
      const created = await apiFetch<{ quoteNumber: string; totalLandedCost: string }>(
        `/api/v1/rfqs/${selectedRfq.id}/quotations`,
        {
          method: "POST",
          json: {
            supplierId: quoteSupplierId,
            freightAmount: quoteFreight || "0",
            additionalCharges: quoteCharges || "0",
            deliveryLeadDays: Number(quoteLeadDays) || 7,
            paymentTerms: quotePaymentTerms.trim(),
            warrantyMonths: Number(quoteWarranty) || 0,
            validUntil: quoteValidUntil,
            ...(quoteNotes.trim() ? { notes: quoteNotes.trim() } : {}),
            items: quoteLines.map((line) => ({
              requisitionItemId: line.requisitionItemId,
              productId: line.productId,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              taxRate: line.taxRate,
            })),
          },
        }
      );

      setQuoteModalOpen(false);
      setBanner(
        `Quotation ${created.quoteNumber} recorded (Landed Cost: ${formatCurrency(
          created.totalLandedCost,
          selectedRfq.currency ?? "INR"
        )}).`
      );
      await Promise.all([openRfqDetail(selectedRfq.id), loadRfqs()]);
    } catch (err) {
      setQuoteError(
        err instanceof ApiClientError ? err.message : "Failed to submit quotation."
      );
    } finally {
      setQuoteSaving(false);
    }
  }

  if (!canRead) {
    return (
      <ErrorState
        title="RFQ workspace access restricted"
        message="Your assigned role does not have permission to view RFQs."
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

  const draftCount = rfqsList.filter((r) => r.status === "DRAFT").length;
  const activeCount = rfqsList.filter(
    (r) => r.status === "PUBLISHED" || r.status === "EVALUATION"
  ).length;
  const awardedCount = rfqsList.filter((r) => r.status === "AWARDED").length;

  const columns: DataTableColumn<RfqRecord>[] = [
    {
      key: "rfq",
      header: "RFQ Number & Title",
      render: (row) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-semibold text-[var(--primary)]">
              {row.rfqNumber}
            </span>
            <span className="font-medium text-[var(--text)]">{row.title}</span>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            PR: <span className="font-mono">{row.prNumber ?? "—"}</span>
            {row.estimatedTotal !== undefined
              ? ` · Est. ${formatCurrency(row.estimatedTotal, row.currency ?? "INR")}`
              : ""}
          </p>
        </div>
      ),
    },
    {
      key: "deadline",
      header: "Deadline",
      render: (row) => (
        <span className="text-xs text-[var(--text-muted)]">
          {formatDateTime(row.submissionDeadline)}
        </span>
      ),
    },
    {
      key: "responses",
      header: "Supplier Responses",
      render: (row) => (
        <div className="text-xs tabular-nums">
          <span className="font-semibold text-[var(--text)]">
            {row.quotedCount ?? 0} / {row.invitedSupplierCount ?? 0}
          </span>{" "}
          <span className="text-[var(--text-muted)]">quoted</span>
        </div>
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
          className="flex items-center justify-end gap-2"
          onClick={(e) => e.stopPropagation()}
        >
          {row.status === "DRAFT" && canManage ? (
            <Button
              variant="primary"
              size="sm"
              loading={publishingId === row.id}
              onClick={() => void handlePublishRfq(row.id)}
              leftIcon={<Send className="h-3.5 w-3.5" />}
            >
              Publish
            </Button>
          ) : null}
          <Button
            variant="outline"
            size="sm"
            onClick={() => void openRfqDetail(row.id)}
          >
            Track Responses
          </Button>
          {canCompare && (row.quotedCount ?? 0) > 0 ? (
            <Link href={`/quotations?rfqId=${row.id}`}>
              <Button
                variant="secondary"
                size="sm"
                rightIcon={<ArrowUpRight className="h-3.5 w-3.5" />}
              >
                Compare
              </Button>
            </Link>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Requests for Quotation (RFQs)
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Generate RFQs from approved PRs, invite verified suppliers, track quote responses, and launch comparison.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadRfqs()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
          {canManage ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => void openCreateModal()}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              Create RFQ from Approved PR
            </Button>
          ) : null}
        </div>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}

      {/* KPI Summary Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Total RFQs</p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">{total}</p>
            </div>
            <div className="rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
              <FileSpreadsheet className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Draft RFQs</p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">{draftCount}</p>
            </div>
            <div className="rounded-lg bg-[var(--surface-muted)] p-2 text-[var(--text-muted)]">
              <FileText className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">
                Published / Evaluation
              </p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">{activeCount}</p>
            </div>
            <div className="rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
              <Clock className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Awarded</p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">{awardedCount}</p>
            </div>
            <div className="rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
              <CheckSquare className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* RFQ Table */}
      <DataTable
        columns={columns}
        data={rfqsList}
        keyExtractor={(row) => row.id}
        loading={loading}
        error={error}
        onRetry={() => void loadRfqs()}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by RFQ number, title, or PR number..."
        filterSlot={
          <Select
            aria-label="Filter by RFQ status"
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value);
              setPage(1);
            }}
            options={[
              { label: "All RFQ Statuses", value: "" },
              ...RFQ_STATUSES.map((s) => ({ label: s, value: s })),
            ]}
          />
        }
        onRowClick={(row) => void openRfqDetail(row.id)}
        emptyTitle="No RFQs created yet"
        emptyDescription="Select an approved purchase requisition to generate a multi-supplier RFQ."
        emptyAction={
          canManage ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => void openCreateModal()}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              Create RFQ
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

      {/* Create RFQ from Approved PR Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Generate RFQ from Approved Requisition"
        description="Only APPROVED requisitions and VERIFIED suppliers are eligible. Creating an RFQ transitions the PR to RFQ_CREATED."
        size="lg"
      >
        {createLoadingDeps ? (
          <LoadingState compact message="Loading approved requisitions and verified suppliers..." />
        ) : (
          <form onSubmit={handleCreateRfq} className="space-y-4">
            {createError ? <ErrorState message={createError} /> : null}

            <FormField label="Approved Purchase Requisition" required>
              <Select
                required
                value={selectedPrId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSelectedPrId(id);
                  const pr = approvedPrs.find((p) => p.id === id);
                  if (pr) {
                    setRfqTitle(`RFQ for ${pr.prNumber}: ${pr.title}`);
                  }
                }}
                placeholder={
                  approvedPrs.length === 0
                    ? "No APPROVED requisitions available"
                    : "Select an approved PR..."
                }
                options={approvedPrs.map((pr) => ({
                  label: `${pr.prNumber} — ${pr.title} (${formatCurrency(
                    pr.estimatedTotal,
                    pr.currency
                  )})`,
                  value: pr.id,
                }))}
              />
            </FormField>

            <div className="grid gap-4 sm:grid-cols-2">
              <FormField label="RFQ Title" required>
                <Input
                  required
                  value={rfqTitle}
                  onChange={(e) => setRfqTitle(e.target.value)}
                  placeholder="RFQ for Steel Sheets & Bearings"
                />
              </FormField>
              <FormField label="Submission Deadline (UTC)" required>
                <Input
                  type="datetime-local"
                  required
                  value={rfqDeadline}
                  onChange={(e) => setRfqDeadline(e.target.value)}
                />
              </FormField>
            </div>

            <FormField label="Commercial Terms & Instructions">
              <Textarea
                rows={2}
                value={rfqNotes}
                onChange={(e) => setRfqNotes(e.target.value)}
                placeholder="Include delivery schedule, freight terms, and warranty expectations."
                className="min-h-[64px]"
              />
            </FormField>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-[var(--text)]">
                  Invite Verified Suppliers <span className="text-[var(--danger)]">*</span>
                </p>
                <span className="text-xs text-[var(--text-muted)]">
                  {selectedSupplierIds.length} selected
                </span>
              </div>

              {verifiedSuppliers.length === 0 ? (
                <EmptyState
                  title="No VERIFIED suppliers available"
                  description="Verify at least one supplier in the Supplier Directory before issuing an RFQ."
                />
              ) : (
                <div className="max-h-52 divide-y divide-[var(--border)] overflow-y-auto rounded-lg border border-[var(--border)]">
                  {verifiedSuppliers.map((sup) => {
                    const checked = selectedSupplierIds.includes(sup.id);
                    return (
                      <label
                        key={sup.id}
                        className="flex cursor-pointer items-center justify-between gap-3 px-3 py-2.5 text-xs hover:bg-[var(--surface-muted)]/50"
                      >
                        <div className="flex items-center gap-2.5">
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleSupplierSelection(sup.id)}
                            className="h-4 w-4 rounded border-[var(--border-strong)] accent-[var(--primary)]"
                          />
                          <div>
                            <p className="font-medium text-[var(--text)]">
                              <span className="font-mono text-[var(--primary)]">
                                {sup.supplierCode}
                              </span>{" "}
                              — {sup.legalName}
                            </p>
                            <p className="text-[11px] text-[var(--text-muted)]">
                              Categories: {sup.categories?.join(", ") || "General"} · Net{" "}
                              {sup.paymentTermsDays}d
                            </p>
                          </div>
                        </div>
                        <Badge variant="success">
                          Score {Number(sup.performanceScore).toFixed(0)}%
                        </Badge>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setCreateOpen(false)}>
                Cancel
              </Button>
              <Button
                type="submit"
                variant="primary"
                loading={createSaving}
                disabled={approvedPrs.length === 0 || verifiedSuppliers.length === 0}
              >
                Create Draft RFQ
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* RFQ Detail, Response Tracking & Quotations Modal */}
      <Modal
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={selectedRfq ? `${selectedRfq.rfqNumber} — ${selectedRfq.title}` : "RFQ Details"}
        description="Monitor invited supplier responses, upload quotations, and proceed to bid comparison."
        size="xl"
      >
        {detailLoading ? (
          <LoadingState compact message="Loading RFQ details and supplier responses..." />
        ) : detailError ? (
          <ErrorState message={detailError} />
        ) : selectedRfq ? (
          <div className="space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 p-4">
              <div className="space-y-1 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <StatusBadge status={selectedRfq.status} />
                  <span className="font-mono text-[var(--text)]">
                    PR: {selectedRfq.requisition?.prNumber ?? selectedRfq.prNumber ?? "—"}
                  </span>
                  <span className="text-[var(--text-muted)]">
                    · Deadline: {formatDateTime(selectedRfq.submissionDeadline)}
                  </span>
                </div>
                {selectedRfq.notes ? (
                  <p className="text-[var(--text-muted)]">{selectedRfq.notes}</p>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {selectedRfq.status === "DRAFT" && canManage ? (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={publishingId === selectedRfq.id}
                    onClick={() => void handlePublishRfq(selectedRfq.id)}
                    leftIcon={<Send className="h-3.5 w-3.5" />}
                  >
                    Publish to Suppliers
                  </Button>
                ) : null}
                {(selectedRfq.status === "PUBLISHED" || selectedRfq.status === "EVALUATION") &&
                canUploadQuote ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => openUploadQuoteModal(selectedRfq)}
                    leftIcon={<Upload className="h-3.5 w-3.5" />}
                  >
                    Record Supplier Quotation
                  </Button>
                ) : null}
                {canCompare && (selectedRfq.quotations?.length ?? 0) > 0 ? (
                  <Link href={`/quotations?rfqId=${selectedRfq.id}`}>
                    <Button
                      variant="primary"
                      size="sm"
                      rightIcon={<ArrowUpRight className="h-3.5 w-3.5" />}
                    >
                      Open Comparison Matrix
                    </Button>
                  </Link>
                ) : null}
              </div>
            </div>

            {/* Requisition Line Items */}
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-[var(--text)]">
                Requested Line Items ({selectedRfq.items?.length ?? 0})
              </h3>
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-muted)]">
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">SKU &amp; Product</th>
                      <th className="px-3 py-2 text-right">Qty</th>
                      <th className="px-3 py-2 text-right">Est. Unit Price</th>
                      <th className="px-3 py-2 text-right">Est. Line Total</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {selectedRfq.items?.map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-2 tabular-nums">{item.lineNumber}</td>
                        <td className="px-3 py-2">
                          <span className="font-mono text-[var(--primary)]">{item.sku}</span>{" "}
                          <span className="font-medium text-[var(--text)]">
                            {item.productName}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {Number(item.quantity)} {item.unit}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums">
                          {formatCurrency(
                            item.estimatedUnitPrice,
                            selectedRfq.requisition?.currency ?? "INR"
                          )}
                        </td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums">
                          {formatCurrency(
                            item.estimatedLineTotal,
                            selectedRfq.requisition?.currency ?? "INR"
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Invited Suppliers Response Tracking */}
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-[var(--text)]">
                Invited Suppliers &amp; Response Tracking
              </h3>
              <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
                {selectedRfq.invitedSuppliers?.map((inv) => (
                  <div
                    key={inv.supplierId}
                    className="flex flex-col gap-2 px-3 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                  >
                    <div>
                      <p className="font-medium text-[var(--text)]">
                        <span className="font-mono text-[var(--primary)]">
                          {inv.supplierCode}
                        </span>{" "}
                        — {inv.legalName ?? inv.supplierName}
                      </p>
                      <p className="text-[11px] text-[var(--text-muted)]">
                        {inv.email} · Invited {formatDateTime(inv.invitedAt)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <StatusBadge
                        status={inv.responseStatus}
                        label={inv.responseStatus === "QUOTED" ? "Quoted" : inv.responseStatus}
                      />
                      {(selectedRfq.status === "PUBLISHED" ||
                        selectedRfq.status === "EVALUATION") &&
                      canUploadQuote ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => openUploadQuoteModal(selectedRfq, inv.supplierId)}
                        >
                          {inv.responseStatus === "QUOTED" ? "Submit Revised Quote" : "Upload Quote"}
                        </Button>
                      ) : null}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Received Quotations */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-[var(--text)]">
                  Submitted Quotations ({selectedRfq.quotations?.length ?? 0})
                </h3>
              </div>

              {!selectedRfq.quotations?.length ? (
                <EmptyState
                  title="No quotations submitted yet"
                  description={
                    selectedRfq.status === "DRAFT"
                      ? "Publish this RFQ so invited suppliers can submit quotes."
                      : "Waiting for invited suppliers to submit quotations, or upload one on their behalf."
                  }
                />
              ) : (
                <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-muted)]">
                        <th className="px-3 py-2">Quote #</th>
                        <th className="px-3 py-2">Supplier</th>
                        <th className="px-3 py-2 text-right">Subtotal</th>
                        <th className="px-3 py-2 text-right">Tax</th>
                        <th className="px-3 py-2 text-right">Freight &amp; Charges</th>
                        <th className="px-3 py-2 text-right">Landed Cost</th>
                        <th className="px-3 py-2">Lead / Valid</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {selectedRfq.quotations.map((q) => (
                        <tr key={q.id}>
                          <td className="px-3 py-2 font-mono font-semibold text-[var(--primary)]">
                            {q.quoteNumber}
                          </td>
                          <td className="px-3 py-2 font-medium text-[var(--text)]">
                            {q.supplierName}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {formatCurrency(q.subtotalAmount, q.currency)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {formatCurrency(q.taxAmount, q.currency)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {formatCurrency(
                              Number(q.freightAmount) + Number(q.additionalCharges),
                              q.currency
                            )}
                          </td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums text-[var(--text)]">
                            {formatCurrency(q.totalLandedCost, q.currency)}
                          </td>
                          <td className="px-3 py-2 text-[var(--text-muted)]">
                            {q.deliveryLeadDays}d · Valid {formatDate(q.validUntil)}
                          </td>
                          <td className="px-3 py-2">
                            <StatusBadge status={q.status} />
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Upload / Submit Quotation Modal */}
      <Modal
        open={quoteModalOpen}
        onClose={() => setQuoteModalOpen(false)}
        title="Record Supplier Quotation"
        description="Enter line-item pricing, taxes, freight, and delivery terms. Landed cost is computed deterministically."
        size="xl"
      >
        <form onSubmit={handleQuoteSubmit} className="space-y-4">
          {quoteError ? <ErrorState message={quoteError} /> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Invited Supplier" required>
              <Select
                required
                value={quoteSupplierId}
                onChange={(e) => setQuoteSupplierId(e.target.value)}
                options={
                  selectedRfq?.invitedSuppliers?.map((s) => ({
                    label: `${s.supplierCode} — ${s.legalName ?? s.supplierName}`,
                    value: s.supplierId,
                  })) ?? []
                }
              />
            </FormField>
            <FormField label="Valid Until" required>
              <Input
                type="date"
                required
                value={quoteValidUntil}
                onChange={(e) => setQuoteValidUntil(e.target.value)}
              />
            </FormField>
          </div>

          <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
            <table className="w-full border-collapse text-left text-xs">
              <thead>
                <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-muted)]">
                  <th className="px-3 py-2">Item</th>
                  <th className="px-3 py-2 w-24">Qty</th>
                  <th className="px-3 py-2 w-32">Unit Price</th>
                  <th className="px-3 py-2 w-24">Tax %</th>
                  <th className="px-3 py-2 text-right">Line Total</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border)]">
                {quoteLines.map((line, idx) => {
                  const calc = safeCalcLine(line.quantity, line.unitPrice, line.taxRate);
                  return (
                    <tr key={line.requisitionItemId}>
                      <td className="px-3 py-2">
                        <p className="font-medium text-[var(--text)]">{line.productName}</p>
                        <p className="font-mono text-[11px] text-[var(--text-subtle)]">
                          {line.sku} · {line.unit}
                        </p>
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          type="number"
                          step="0.01"
                          min="0.01"
                          required
                          value={line.quantity}
                          onChange={(e) => {
                            const val = e.target.value;
                            setQuoteLines((prev) =>
                              prev.map((l, i) => (i === idx ? { ...l, quantity: val } : l))
                            );
                          }}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={line.unitPrice}
                          onChange={(e) => {
                            const val = e.target.value;
                            setQuoteLines((prev) =>
                              prev.map((l, i) => (i === idx ? { ...l, unitPrice: val } : l))
                            );
                          }}
                        />
                      </td>
                      <td className="px-3 py-2">
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          required
                          value={line.taxRate}
                          onChange={(e) => {
                            const val = e.target.value;
                            setQuoteLines((prev) =>
                              prev.map((l, i) => (i === idx ? { ...l, taxRate: val } : l))
                            );
                          }}
                        />
                      </td>
                      <td className="px-3 py-2 text-right font-semibold tabular-nums">
                        {formatCurrency(
                          calc.lineTotal,
                          selectedRfq?.requisition?.currency ?? "INR"
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="grid gap-3 sm:grid-cols-5">
            <FormField label="Freight Amount">
              <Input
                type="number"
                step="0.01"
                min="0"
                value={quoteFreight}
                onChange={(e) => setQuoteFreight(e.target.value)}
              />
            </FormField>
            <FormField label="Additional Charges">
              <Input
                type="number"
                step="0.01"
                min="0"
                value={quoteCharges}
                onChange={(e) => setQuoteCharges(e.target.value)}
              />
            </FormField>
            <FormField label="Lead Time (Days)" required>
              <Input
                type="number"
                min="1"
                required
                value={quoteLeadDays}
                onChange={(e) => setQuoteLeadDays(e.target.value)}
              />
            </FormField>
            <FormField label="Warranty (Months)">
              <Input
                type="number"
                min="0"
                value={quoteWarranty}
                onChange={(e) => setQuoteWarranty(e.target.value)}
              />
            </FormField>
            <FormField label="Payment Terms" required>
              <Input
                required
                value={quotePaymentTerms}
                onChange={(e) => setQuotePaymentTerms(e.target.value)}
              />
            </FormField>
          </div>

          <FormField label="Quotation Notes">
            <Textarea
              rows={2}
              value={quoteNotes}
              onChange={(e) => setQuoteNotes(e.target.value)}
              className="min-h-[56px]"
            />
          </FormField>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/50 px-4 py-3 text-xs">
            <div className="flex flex-wrap gap-4 tabular-nums">
              <span>
                Subtotal:{" "}
                <strong className="text-[var(--text)]">
                  {formatCurrency(
                    quotePreviewTotals.subtotal,
                    selectedRfq?.requisition?.currency ?? "INR"
                  )}
                </strong>
              </span>
              <span>
                Tax:{" "}
                <strong className="text-[var(--text)]">
                  {formatCurrency(
                    quotePreviewTotals.tax,
                    selectedRfq?.requisition?.currency ?? "INR"
                  )}
                </strong>
              </span>
            </div>
            <div className="text-sm font-bold tabular-nums text-[var(--primary)]">
              Total Landed Cost:{" "}
              {formatCurrency(
                quotePreviewTotals.totalLanded,
                selectedRfq?.requisition?.currency ?? "INR"
              )}
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setQuoteModalOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={quoteSaving}>
              Submit Quotation
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
