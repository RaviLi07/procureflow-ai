"use client";

import * as React from "react";
import {
  AlertTriangle,
  ArrowRightLeft,
  Banknote,
  CheckCircle2,
  Eye,
  FileSearch,
  FileUp,
  Plus,
  RefreshCw,
  Send,
  ShieldAlert,
  Sparkles,
  Trash2,
  XCircle,
} from "lucide-react";
import {
  apiFetch,
  apiFetchWithMeta,
  ApiClientError,
  extractCollection,
} from "@/lib/api-client";
import { INVOICE_STATUSES, PAYMENT_STATUSES } from "@/lib/contracts/enums";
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

interface InvoiceSummaryRow {
  id: string;
  internalInvoiceNumber: string;
  supplierInvoiceNumber: string;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  purchaseOrderId: string;
  poNumber: string;
  invoiceDate: string;
  dueDate: string;
  supplierGstin: string | null;
  currency: string;
  subtotalAmount: string;
  taxAmount: string;
  totalAmount: string;
  status: string;
  paymentStatus: string;
  erpHandoffRef: string | null;
  latestMatchStatus: string | null;
  discrepancyCount: number;
  createdAt: string;
}

interface InvoiceItemDetail {
  id: string;
  poItemId: string | null;
  productId: string | null;
  productSku: string | null;
  productName: string | null;
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

interface PoItemSummary {
  id: string;
  lineNumber: number;
  productId: string;
  productSku: string | null;
  productName: string | null;
  unit: string;
  quantityOrdered: string;
  quantityReceived: string;
  unitPrice: string;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

interface PostedGrnSummary {
  id: string;
  grnNumber: string;
  deliveryChallanNumber: string | null;
  status: string;
  postedAt: string | null;
  items: Array<{
    id: string;
    poItemId: string;
    productId: string;
    quantityReceived: string;
    quantityAccepted: string;
    quantityDamaged: string;
    quantityRejected: string;
  }>;
}

interface InvoiceMatchRecord {
  id: string;
  matchStatus: string;
  grnIds: string[];
  quantityVariance: string;
  priceVariance: string;
  taxVariance: string;
  discrepancies: Array<{
    type?: string;
    severity?: string;
    description?: string;
    expected?: string;
    actual?: string;
    variance?: string;
    message?: string;
  }>;
  exceptionReason: string | null;
  resolvedBy: string | null;
  resolvedAt: string | null;
  createdAt: string;
}

interface InvoiceDetailPayload {
  invoice: {
    id: string;
    internalInvoiceNumber: string;
    supplierInvoiceNumber: string;
    supplierId: string;
    purchaseOrderId: string;
    invoiceDate: string;
    dueDate: string;
    supplierGstin: string | null;
    currency: string;
    subtotalAmount: string;
    taxAmount: string;
    totalAmount: string;
    status: string;
    paymentStatus: string;
    erpHandoffRef: string | null;
    approvedAt: string | null;
    createdAt: string;
  };
  items: InvoiceItemDetail[];
  purchaseOrder: {
    id: string;
    poNumber: string;
    revisionNumber: number;
    status: string;
    currency: string;
    subtotalAmount: string;
    taxAmount: string;
    totalAmount: string;
    paymentTerms: string;
  } | null;
  poItems: PoItemSummary[];
  supplier: {
    id: string;
    supplierCode: string;
    legalName: string;
    gstin: string | null;
    email: string;
  } | null;
  postedGrns: PostedGrnSummary[];
  invoiceMatches: InvoiceMatchRecord[];
  documentRecord: {
    id: string;
    fileName: string;
    mimeType: string;
    fileSizeBytes: number;
    sha256Checksum: string;
  } | null;
  uploadedByUser: { id: string; fullName: string; email: string } | null;
  approvedByUser: { id: string; fullName: string; email: string } | null;
}

interface PoOption {
  id: string;
  poNumber: string;
  revisionNumber: number;
  supplierId: string;
  supplierName: string;
  currency: string;
  totalAmount: string;
  status: string;
}

interface PoDetailForUpload {
  id: string;
  poNumber: string;
  currency: string;
  supplier: {
    id: string;
    legalName: string;
    gstin: string | null;
    paymentTermsDays: number;
  } | null;
  items: Array<{
    id: string;
    productId: string;
    productSku: string;
    productName: string;
    quantityOrdered: string;
    unitPrice: string;
    taxRate: string;
  }>;
}

interface OcrExtractResponse {
  format: string;
  supplierInvoiceNumber: string | null;
  supplierGstin: string | null;
  poNumber: string | null;
  invoiceDate: string | null;
  dueDate: string | null;
  currency: string;
  subtotalAmount: string | null;
  taxAmount: string | null;
  totalAmount: string | null;
  items: Array<{
    description: string;
    quantity: string;
    unitPrice: string;
    taxRate: string;
    taxAmount: string;
    lineTotal: string;
  }>;
  confidence: {
    overall: number;
    level: "HIGH" | "MEDIUM" | "LOW";
    matchedFieldsCount: number;
    warnings: string[];
  };
}

interface EditableInvoiceLine {
  poItemId: string;
  productId: string;
  description: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
}

const ELIGIBLE_PO_STATUSES = new Set([
  "APPROVED",
  "ISSUED",
  "ACKNOWLEDGED",
  "PARTIALLY_RECEIVED",
  "RECEIVED",
  "CLOSED",
]);

function num(v: string | number | null | undefined): number {
  const n = typeof v === "string" ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export default function InvoicesPage() {
  const { user } = useSession();
  const canRead = hasPermission(user.role, "invoices:read");
  const canManage = hasPermission(user.role, "invoices:manage");
  const canMatch = hasPermission(user.role, "invoices:match");
  const canApprove = hasPermission(user.role, "invoices:approve");
  const canHandoff = hasPermission(user.role, "invoices:handoff");
  const isSupplier = user.role === "SUPPLIER";

  const [invoicesList, setInvoicesList] = React.useState<InvoiceSummaryRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [paymentFilter, setPaymentFilter] = React.useState("");
  const [page, setPage] = React.useState(1);
  const pageSize = 20;
  const [total, setTotal] = React.useState(0);

  // Detail modal state
  const [detailOpen, setDetailOpen] = React.useState(false);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<InvoiceDetailPayload | null>(null);
  const [actionBusy, setActionBusy] = React.useState<string | null>(null);

  // Override Exception modal state
  const [overrideOpen, setOverrideOpen] = React.useState(false);
  const [overrideReason, setOverrideReason] = React.useState("");
  const [overrideError, setOverrideError] = React.useState<string | null>(null);

  // Reject modal state
  const [rejectOpen, setRejectOpen] = React.useState(false);
  const [rejectReason, setRejectReason] = React.useState("");
  const [rejectError, setRejectError] = React.useState<string | null>(null);

  // Upload & OCR Extract modal state
  const [uploadOpen, setUploadOpen] = React.useState(false);
  const [poOptions, setPoOptions] = React.useState<PoOption[]>([]);
  const [selectedPoId, setSelectedPoId] = React.useState("");
  const [selectedPoDetail, setSelectedPoDetail] = React.useState<PoDetailForUpload | null>(null);
  const [rawOcrText, setRawOcrText] = React.useState("");
  const [ocrFile, setOcrFile] = React.useState<File | null>(null);
  const [ocrBusy, setOcrBusy] = React.useState(false);
  const [ocrResult, setOcrResult] = React.useState<OcrExtractResponse | null>(null);
  const [supplierInvoiceNumber, setSupplierInvoiceNumber] = React.useState("");
  const [supplierGstin, setSupplierGstin] = React.useState("");
  const [invoiceDate, setInvoiceDate] = React.useState(() =>
    new Date().toISOString().slice(0, 10)
  );
  const [dueDate, setDueDate] = React.useState(() =>
    new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10)
  );
  const [uploadLines, setUploadLines] = React.useState<EditableInvoiceLine[]>([
    { poItemId: "", productId: "", description: "", quantity: "1", unitPrice: "0", taxRate: "18" },
  ]);
  const [uploadError, setUploadError] = React.useState<string | null>(null);
  const [uploadSaving, setUploadSaving] = React.useState(false);

  React.useEffect(() => {
    if (search === debouncedSearch) return;
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 250);
    return () => clearTimeout(t);
  }, [search, debouncedSearch]);

  const loadInvoices = React.useCallback(async () => {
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
      if (paymentFilter) params.set("paymentStatus", paymentFilter);

      const { data, meta } = await apiFetchWithMeta<unknown>(
        `/api/v1/invoices?${params.toString()}`
      );
      const list = extractCollection<InvoiceSummaryRow>(data, ["invoices", "items"]);
      setInvoicesList(list);
      setTotal(meta.pagination?.total ?? list.length);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Unable to load invoices."
      );
    } finally {
      setLoading(false);
    }
  }, [canRead, page, pageSize, debouncedSearch, statusFilter, paymentFilter]);

  React.useEffect(() => {
    void loadInvoices();
  }, [loadInvoices]);

  const openInvoiceDetail = async (invoiceId: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    try {
      const payload = await apiFetch<InvoiceDetailPayload>(`/api/v1/invoices/${invoiceId}`);
      setDetail(payload);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError ? err.message : "Unable to load invoice details."
      );
      setDetail(null);
    } finally {
      setDetailLoading(false);
    }
  };

  const openUploadModal = async () => {
    setUploadOpen(true);
    setUploadError(null);
    setOcrResult(null);
    setRawOcrText("");
    setOcrFile(null);
    setSupplierInvoiceNumber("");
    setSupplierGstin("");
    setSelectedPoId("");
    setSelectedPoDetail(null);
    setUploadLines([
      { poItemId: "", productId: "", description: "", quantity: "1", unitPrice: "0", taxRate: "18" },
    ]);

    try {
      const res = await apiFetch<unknown>("/api/v1/purchase-orders?pageSize=100");
      const allPos = extractCollection<PoOption>(res, ["purchaseOrders", "items"]);
      setPoOptions(allPos.filter((p) => ELIGIBLE_PO_STATUSES.has(p.status)));
    } catch {
      setPoOptions([]);
    }
  };

  const handleSelectPo = async (poId: string) => {
    setSelectedPoId(poId);
    setSelectedPoDetail(null);
    if (!poId) return;

    try {
      const poData = await apiFetch<PoDetailForUpload>(`/api/v1/purchase-orders/${poId}`);
      setSelectedPoDetail(poData);
      if (poData.supplier?.gstin && !supplierGstin) {
        setSupplierGstin(poData.supplier.gstin);
      }
      if (poData.supplier?.paymentTermsDays) {
        const invDt = new Date(`${invoiceDate}T00:00:00Z`);
        if (!Number.isNaN(invDt.getTime())) {
          setDueDate(
            new Date(invDt.getTime() + poData.supplier.paymentTermsDays * 86_400_000)
              .toISOString()
              .slice(0, 10)
          );
        }
      }
      if (poData.items.length > 0 && uploadLines.length === 1 && !uploadLines[0].description) {
        setUploadLines(
          poData.items.map((item) => ({
            poItemId: item.id,
            productId: item.productId,
            description: `${item.productSku} - ${item.productName}`,
            quantity: String(num(item.quantityOrdered)),
            unitPrice: String(num(item.unitPrice)),
            taxRate: String(num(item.taxRate)),
          }))
        );
      }
    } catch (err) {
      setUploadError(
        err instanceof ApiClientError ? err.message : "Failed to load PO line items."
      );
    }
  };

  const handleLoadSampleOcr = () => {
    const poNum = selectedPoDetail?.poNumber ?? "PO-2026-0001";
    const gstin = selectedPoDetail?.supplier?.gstin ?? "29ABCDE1234F1Z5";
    const sampleLines =
      selectedPoDetail && selectedPoDetail.items.length > 0
        ? selectedPoDetail.items
            .map(
              (i, idx) =>
                `${idx + 1} | ${i.productName} | ${num(i.quantityOrdered)} | ${num(i.unitPrice).toFixed(2)} | ${num(i.taxRate)}%`
            )
            .join("\n")
        : `1 | Industrial Grade Steel Bolts | 100 | 45.00 | 18%\n2 | Safety Helmets | 20 | 350.00 | 18%`;

    setRawOcrText(
      `TAX INVOICE\nInvoice Number: SUP-INV-${Math.floor(1000 + Math.random() * 9000)}\nPO Number: ${poNum}\nSupplier GSTIN: ${gstin}\nInvoice Date: ${invoiceDate}\nDue Date: ${dueDate}\n\n${sampleLines}`
    );
  };

  const handleRunOcrExtract = async () => {
    if (!ocrFile && !rawOcrText.trim()) {
      setUploadError("Paste invoice text or attach an invoice file before running OCR extraction.");
      return;
    }
    setOcrBusy(true);
    setUploadError(null);
    try {
      let extracted: OcrExtractResponse;
      if (ocrFile) {
        const fd = new FormData();
        fd.append("file", ocrFile);
        if (rawOcrText.trim()) fd.append("rawText", rawOcrText.trim());
        extracted = await apiFetch<OcrExtractResponse>("/api/v1/invoices/ocr-extract", {
          method: "POST",
          body: fd,
        });
      } else {
        extracted = await apiFetch<OcrExtractResponse>("/api/v1/invoices/ocr-extract", {
          method: "POST",
          json: { rawText: rawOcrText },
        });
      }

      setOcrResult(extracted);
      if (extracted.supplierInvoiceNumber) {
        setSupplierInvoiceNumber(extracted.supplierInvoiceNumber);
      }
      if (extracted.supplierGstin) {
        setSupplierGstin(extracted.supplierGstin);
      }
      if (extracted.invoiceDate) {
        setInvoiceDate(extracted.invoiceDate);
      }
      if (extracted.dueDate) {
        setDueDate(extracted.dueDate);
      }

      if (extracted.items.length > 0) {
        const poItemsList = selectedPoDetail?.items ?? [];
        setUploadLines(
          extracted.items.map((item, idx) => {
            const matchedPoItem =
              poItemsList.find((p) =>
                item.description.toLowerCase().includes(p.productName.toLowerCase()) ||
                item.description.toLowerCase().includes(p.productSku.toLowerCase())
              ) ?? poItemsList[idx];

            return {
              poItemId: matchedPoItem?.id ?? "",
              productId: matchedPoItem?.productId ?? "",
              description: item.description,
              quantity: String(num(item.quantity)),
              unitPrice: String(num(item.unitPrice)),
              taxRate: String(num(item.taxRate)),
            };
          })
        );
      }
    } catch (err) {
      setUploadError(
        err instanceof ApiClientError ? err.message : "OCR extraction failed."
      );
    } finally {
      setOcrBusy(false);
    }
  };

  const handleSubmitInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedPoId) {
      setUploadError("Please select a Purchase Order.");
      return;
    }
    if (!supplierInvoiceNumber.trim()) {
      setUploadError("Supplier Invoice Number is required.");
      return;
    }
    const validLines = uploadLines.filter(
      (l) => l.description.trim() && num(l.quantity) > 0 && num(l.unitPrice) >= 0
    );
    if (validLines.length === 0) {
      setUploadError("At least one valid invoice line item is required.");
      return;
    }

    setUploadSaving(true);
    setUploadError(null);
    try {
      const payload = {
        purchaseOrderId: selectedPoId,
        supplierInvoiceNumber: supplierInvoiceNumber.trim(),
        invoiceDate,
        dueDate,
        supplierGstin: supplierGstin.trim() || null,
        currency: selectedPoDetail?.currency ?? "INR",
        ocrExtractedData: ocrResult ? (ocrResult as unknown as Record<string, unknown>) : null,
        rawText: rawOcrText.trim() || undefined,
        items: validLines.map((l) => ({
          poItemId: l.poItemId || null,
          productId: l.productId || null,
          description: l.description.trim(),
          quantity: num(l.quantity),
          unitPrice: num(l.unitPrice),
          taxRate: num(l.taxRate),
        })),
      };

      let created: { invoice: { id: string; internalInvoiceNumber: string } };
      if (ocrFile) {
        const fd = new FormData();
        fd.append("payload", JSON.stringify(payload));
        fd.append("file", ocrFile);
        created = await apiFetch<{ invoice: { id: string; internalInvoiceNumber: string } }>(
          "/api/v1/invoices",
          { method: "POST", body: fd }
        );
      } else {
        created = await apiFetch<{ invoice: { id: string; internalInvoiceNumber: string } }>(
          "/api/v1/invoices",
          { method: "POST", json: payload }
        );
      }

      setUploadOpen(false);
      setBanner(
        `Invoice ${created.invoice.internalInvoiceNumber} uploaded successfully. Run 3-way match to verify against PO & GRNs.`
      );
      await loadInvoices();
      await openInvoiceDetail(created.invoice.id);
    } catch (err) {
      setUploadError(
        err instanceof ApiClientError ? err.message : "Failed to upload invoice."
      );
    } finally {
      setUploadSaving(false);
    }
  };

  const handleRunThreeWayMatch = async (invoiceId: string) => {
    setActionBusy("match");
    setDetailError(null);
    try {
      const res = await apiFetch<{
        match: { matchStatus: string };
        discrepancies: unknown[];
      }>(`/api/v1/invoices/${invoiceId}/match`, {
        method: "POST",
        json: {},
      });
      setBanner(
        res.match.matchStatus === "MATCHED"
          ? "3-Way Match passed cleanly with zero discrepancies."
          : `3-Way Match completed: ${res.discrepancies.length} discrepancy(ies) flagged for finance review.`
      );
      await Promise.all([openInvoiceDetail(invoiceId), loadInvoices()]);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError ? err.message : "Failed to run 3-way match."
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleStandardApprove = async (invoiceId: string) => {
    setActionBusy("approve");
    setDetailError(null);
    try {
      await apiFetch(`/api/v1/invoices/${invoiceId}/approve`, {
        method: "POST",
        json: { overrideException: false },
      });
      setBanner("Invoice approved by Finance and scheduled for payment.");
      await Promise.all([openInvoiceDetail(invoiceId), loadInvoices()]);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError ? err.message : "Failed to approve invoice."
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleOverrideApprove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    if (overrideReason.trim().length < 10) {
      setOverrideError("Exception override reason must be at least 10 characters.");
      return;
    }
    setActionBusy("override");
    setOverrideError(null);
    try {
      await apiFetch(`/api/v1/invoices/${detail.invoice.id}/approve`, {
        method: "POST",
        json: {
          overrideException: true,
          exceptionReason: overrideReason.trim(),
        },
      });
      setOverrideOpen(false);
      setOverrideReason("");
      setBanner(
        `Invoice ${detail.invoice.internalInvoiceNumber} approved with controlled exception override.`
      );
      await Promise.all([openInvoiceDetail(detail.invoice.id), loadInvoices()]);
    } catch (err) {
      setOverrideError(
        err instanceof ApiClientError ? err.message : "Failed to override and approve invoice."
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleRejectInvoice = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!detail) return;
    if (rejectReason.trim().length < 3) {
      setRejectError("Please provide a rejection reason (at least 3 characters).");
      return;
    }
    setActionBusy("reject");
    setRejectError(null);
    try {
      await apiFetch(`/api/v1/invoices/${detail.invoice.id}/reject`, {
        method: "POST",
        json: { reason: rejectReason.trim() },
      });
      setRejectOpen(false);
      setRejectReason("");
      setBanner(`Invoice ${detail.invoice.internalInvoiceNumber} rejected.`);
      await Promise.all([openInvoiceDetail(detail.invoice.id), loadInvoices()]);
    } catch (err) {
      setRejectError(
        err instanceof ApiClientError ? err.message : "Failed to reject invoice."
      );
    } finally {
      setActionBusy(null);
    }
  };

  const handleErpAction = async (invoiceId: string, action: "HANDOFF" | "MARK_PAID") => {
    setActionBusy(action);
    setDetailError(null);
    try {
      const res = await apiFetch<{ invoice: { erpHandoffRef: string | null } }>(
        `/api/v1/invoices/${invoiceId}/erp-handoff`,
        {
          method: "POST",
          json: { action, erpSystem: "SAP_S4HANA" },
        }
      );
      setBanner(
        action === "MARK_PAID"
          ? `Invoice settled and marked PAID (ERP Ref: ${res.invoice.erpHandoffRef ?? "—"}).`
          : `Invoice handed off to ERP successfully (Ref: ${res.invoice.erpHandoffRef ?? "—"}).`
      );
      await Promise.all([openInvoiceDetail(invoiceId), loadInvoices()]);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError ? err.message : "ERP handoff operation failed."
      );
    } finally {
      setActionBusy(null);
    }
  };

  const uploadTotalsPreview = React.useMemo(() => {
    let sub = 0;
    let tax = 0;
    for (const line of uploadLines) {
      const lineSub = num(line.quantity) * num(line.unitPrice);
      const lineTax = (lineSub * num(line.taxRate)) / 100;
      sub += lineSub;
      tax += lineTax;
    }
    return { subtotal: sub, tax, total: sub + tax };
  }, [uploadLines]);

  const kpiCounts = React.useMemo(() => {
    const flagged = invoicesList.filter((i) => i.status === "DISCREPANCY_FLAGGED").length;
    const approved = invoicesList.filter((i) => i.status === "FINANCE_APPROVED").length;
    const paidOrHandedOff = invoicesList.filter(
      (i) => i.status === "HANDED_OFF" || i.paymentStatus === "PAID"
    ).length;
    return { flagged, approved, paidOrHandedOff };
  }, [invoicesList]);

  const columns: DataTableColumn<InvoiceSummaryRow>[] = [
    {
      key: "invoiceNumber",
      header: "Invoice #",
      render: (row) => (
        <div className="space-y-0.5">
          <button
            type="button"
            onClick={() => void openInvoiceDetail(row.id)}
            className="font-semibold text-[var(--primary)] hover:underline text-left"
          >
            {row.internalInvoiceNumber}
          </button>
          <p className="text-xs text-[var(--text-muted)]">Sup: {row.supplierInvoiceNumber}</p>
        </div>
      ),
    },
    {
      key: "poAndSupplier",
      header: "PO & Supplier",
      render: (row) => (
        <div className="space-y-0.5">
          <p className="font-medium text-[var(--text)]">{row.supplierName}</p>
          <p className="text-xs text-[var(--text-muted)]">
            {row.poNumber} · {row.supplierCode}
          </p>
        </div>
      ),
    },
    {
      key: "dates",
      header: "Dates",
      render: (row) => (
        <div className="space-y-0.5 text-xs">
          <p className="text-[var(--text)]">Inv: {formatDate(row.invoiceDate)}</p>
          <p className="text-[var(--text-muted)]">Due: {formatDate(row.dueDate)}</p>
        </div>
      ),
    },
    {
      key: "totalAmount",
      header: "Total",
      align: "right",
      render: (row) => (
        <span className="font-semibold tabular-nums">
          {formatCurrency(row.totalAmount, row.currency)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Match & Status",
      render: (row) => (
        <div className="flex flex-wrap items-center gap-1.5">
          <StatusBadge status={row.status} />
          {row.discrepancyCount > 0 && row.status === "DISCREPANCY_FLAGGED" ? (
            <Badge variant="danger">{row.discrepancyCount} issue(s)</Badge>
          ) : null}
        </div>
      ),
    },
    {
      key: "paymentStatus",
      header: "Payment / ERP",
      render: (row) => (
        <div className="space-y-0.5">
          <StatusBadge status={row.paymentStatus} />
          {row.erpHandoffRef ? (
            <p className="text-[11px] font-mono text-[var(--text-muted)]">{row.erpHandoffRef}</p>
          ) : null}
        </div>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (row) => (
        <Button
          variant="outline"
          size="sm"
          onClick={() => void openInvoiceDetail(row.id)}
          leftIcon={<Eye className="h-3.5 w-3.5" />}
        >
          Inspect
        </Button>
      ),
    },
  ];

  // Build side-by-side 3-way comparison rows for detail modal
  const sideBySideRows = React.useMemo(() => {
    if (!detail) return [];
    const poById = new Map(detail.poItems.map((p) => [p.id, p]));
    const poByProduct = new Map(detail.poItems.map((p) => [p.productId, p]));

    const acceptedByPoItem = new Map<string, number>();
    for (const grn of detail.postedGrns) {
      for (const gi of grn.items) {
        acceptedByPoItem.set(
          gi.poItemId,
          (acceptedByPoItem.get(gi.poItemId) ?? 0) + num(gi.quantityAccepted)
        );
      }
    }

    return detail.items.map((item) => {
      const poItem =
        (item.poItemId ? poById.get(item.poItemId) : undefined) ??
        (item.productId ? poByProduct.get(item.productId) : undefined);

      const poOrderedQty = poItem ? num(poItem.quantityOrdered) : 0;
      const poUnitPrice = poItem ? num(poItem.unitPrice) : 0;
      const poTaxRate = poItem ? num(poItem.taxRate) : 0;
      const grnAcceptedQty = poItem ? (acceptedByPoItem.get(poItem.id) ?? 0) : 0;

      const invQty = num(item.quantity);
      const invPrice = num(item.unitPrice);
      const invTax = num(item.taxAmount);
      const expectedTax = (invQty * invPrice * poTaxRate) / 100;

      const qtyVariance = invQty - grnAcceptedQty;
      const priceVariance = poItem ? invPrice - poUnitPrice : invPrice;
      const taxVariance = poItem ? invTax - expectedTax : invTax;

      const hasVariance =
        !poItem ||
        qtyVariance > 0 ||
        Math.abs(priceVariance) > 0.0001 ||
        Math.abs(taxVariance) > 0.05;

      return {
        id: item.id,
        description: item.description,
        sku: item.productSku ?? poItem?.productSku ?? null,
        poMatched: Boolean(poItem),
        poOrderedQty,
        poUnitPrice,
        poTaxRate,
        grnAcceptedQty,
        invQty,
        invPrice,
        invTax,
        invLineTotal: num(item.lineTotal),
        qtyVariance,
        priceVariance,
        taxVariance,
        hasVariance,
      };
    });
  }, [detail]);

  if (!canRead) {
    return (
      <ErrorState
        title="Access restricted"
        message="You do not have permission to view invoices."
      />
    );
  }

  const latestMatch = detail?.invoiceMatches[0] ?? null;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)]">
            {isSupplier ? "My Invoices & Payment Status" : "Invoices & 3-Way Matching"}
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            {isSupplier
              ? "Track submitted invoices, three-way match verification, and scheduled ERP payouts."
              : "OCR extraction, deterministic PO vs GRN vs Invoice 3-way matching, controlled exception overrides, and ERP handoff."}
          </p>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadInvoices()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
          {canManage ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => void openUploadModal()}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              Upload & OCR Invoice
            </Button>
          ) : null}
        </div>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}

      {/* Summary KPI strip */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="py-4">
            <p className="text-xs font-medium text-[var(--text-muted)]">Total Invoices</p>
            <p className="mt-1 text-2xl font-bold tabular-nums">{total}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-xs font-medium text-[var(--text-muted)]">Discrepancy Flagged</p>
            <p className="mt-1 text-2xl font-bold text-[var(--danger)] tabular-nums">
              {kpiCounts.flagged}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-xs font-medium text-[var(--text-muted)]">Finance Approved</p>
            <p className="mt-1 text-2xl font-bold text-[var(--success)] tabular-nums">
              {kpiCounts.approved}
            </p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="py-4">
            <p className="text-xs font-medium text-[var(--text-muted)]">Handed Off / Paid</p>
            <p className="mt-1 text-2xl font-bold text-[var(--primary)] tabular-nums">
              {kpiCounts.paidOrHandedOff}
            </p>
          </CardContent>
        </Card>
      </div>

      <DataTable
        columns={columns}
        data={invoicesList}
        keyExtractor={(row) => row.id}
        loading={loading}
        error={error}
        onRetry={() => void loadInvoices()}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search invoice #, supplier invoice #, PO #, supplier..."
        emptyTitle="No invoices found"
        emptyDescription={
          canManage
            ? "Upload a supplier invoice or run OCR extraction to begin 3-way matching."
            : "No invoices match your active filters."
        }
        filterSlot={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              aria-label="Filter by invoice status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              className="w-48"
            >
              <option value="">All Invoice Statuses</option>
              {INVOICE_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.replace(/_/g, " ")}
                </option>
              ))}
            </Select>
            <Select
              aria-label="Filter by payment status"
              value={paymentFilter}
              onChange={(e) => {
                setPaymentFilter(e.target.value);
                setPage(1);
              }}
              className="w-48"
            >
              <option value="">All Payment Statuses</option>
              {PAYMENT_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {s.replace(/_/g, " ")}
                </option>
              ))}
            </Select>
          </div>
        }
        pagination={{
          page,
          pageSize,
          total,
          onPageChange: setPage,
        }}
      />

      {/* Upload & OCR Extract Modal */}
      <Modal
        open={uploadOpen}
        onClose={() => setUploadOpen(false)}
        title="Upload Supplier Invoice & OCR Extract"
        description="Attach an invoice file or paste raw text to auto-extract GSTIN, invoice #, dates, and line items."
        size="xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setUploadOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              form="upload-invoice-form"
              loading={uploadSaving}
              leftIcon={<FileUp className="h-4 w-4" />}
            >
              Save Invoice
            </Button>
          </>
        }
      >
        <form id="upload-invoice-form" onSubmit={handleSubmitInvoice} className="space-y-5">
          {uploadError ? <ErrorState title="Upload failed" message={uploadError} /> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Purchase Order" required>
              <Select
                value={selectedPoId}
                onChange={(e) => void handleSelectPo(e.target.value)}
                required
              >
                <option value="">Select eligible Purchase Order...</option>
                {poOptions.map((po) => (
                  <option key={po.id} value={po.id}>
                    {po.poNumber} (Rev #{po.revisionNumber}) — {po.supplierName} ({po.status})
                  </option>
                ))}
              </Select>
            </FormField>
            <FormField label="Supplier Master Info">
              <div className="flex h-9 items-center rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-3 text-xs text-[var(--text-muted)]">
                {selectedPoDetail?.supplier
                  ? `${selectedPoDetail.supplier.legalName} · GSTIN: ${selectedPoDetail.supplier.gstin ?? "Not on file"}`
                  : "Select a PO to load supplier details"}
              </div>
            </FormField>
          </div>

          {/* OCR Panel */}
          <Card className="border-dashed bg-[var(--surface-muted)]/20">
            <CardHeader className="py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <CardTitle className="flex items-center gap-2 text-sm">
                  <Sparkles className="h-4 w-4 text-[var(--primary)]" />
                  Structured OCR Extractor
                </CardTitle>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={handleLoadSampleOcr}
                  >
                    Load Sample Text
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    loading={ocrBusy}
                    onClick={() => void handleRunOcrExtract()}
                    leftIcon={<FileSearch className="h-3.5 w-3.5" />}
                  >
                    Extract Fields
                  </Button>
                </div>
              </div>
            </CardHeader>
            <CardContent className="space-y-3 py-3">
              <div className="grid gap-3 sm:grid-cols-2">
                <FormField label="Upload Invoice File (.txt, .json, .csv, .pdf)">
                  <Input
                    type="file"
                    accept=".txt,.json,.csv,.pdf"
                    onChange={(e) => setOcrFile(e.target.files?.[0] ?? null)}
                  />
                </FormField>
                <div className="flex items-end">
                  {ocrResult ? (
                    <div className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="font-medium">OCR Confidence</span>
                        <Badge
                          variant={
                            ocrResult.confidence.level === "HIGH"
                              ? "success"
                              : ocrResult.confidence.level === "MEDIUM"
                                ? "warning"
                                : "danger"
                          }
                        >
                          {ocrResult.confidence.level} ({Math.round(ocrResult.confidence.overall * 100)}%)
                        </Badge>
                      </div>
                      {ocrResult.confidence.warnings.length > 0 ? (
                        <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                          {ocrResult.confidence.warnings[0]}
                        </p>
                      ) : null}
                    </div>
                  ) : (
                    <p className="text-xs text-[var(--text-muted)]">
                      Paste invoice text below or upload a file, then click Extract Fields to auto-populate the form.
                    </p>
                  )}
                </div>
              </div>

              <FormField label="Raw Invoice Text / JSON">
                <Textarea
                  rows={4}
                  value={rawOcrText}
                  onChange={(e) => setRawOcrText(e.target.value)}
                  placeholder="Paste supplier invoice text or JSON here..."
                />
              </FormField>
            </CardContent>
          </Card>

          {/* Invoice Header Fields */}
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <FormField label="Supplier Invoice #" required>
              <Input
                value={supplierInvoiceNumber}
                onChange={(e) => setSupplierInvoiceNumber(e.target.value)}
                placeholder="e.g. SUP-INV-2026-01"
                required
              />
            </FormField>
            <FormField label="Supplier GSTIN (15-char)">
              <Input
                value={supplierGstin}
                onChange={(e) => setSupplierGstin(e.target.value.toUpperCase())}
                placeholder="29ABCDE1234F1Z5"
                maxLength={15}
              />
            </FormField>
            <FormField label="Invoice Date" required>
              <Input
                type="date"
                value={invoiceDate}
                onChange={(e) => setInvoiceDate(e.target.value)}
                required
              />
            </FormField>
            <FormField label="Due Date" required>
              <Input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                required
              />
            </FormField>
          </div>

          {/* Line Items */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-semibold text-[var(--text)]">Invoice Line Items</h3>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setUploadLines((prev) => [
                    ...prev,
                    {
                      poItemId: "",
                      productId: "",
                      description: "",
                      quantity: "1",
                      unitPrice: "0",
                      taxRate: "18",
                    },
                  ])
                }
                leftIcon={<Plus className="h-3.5 w-3.5" />}
              >
                Add Line
              </Button>
            </div>

            <div className="space-y-2">
              {uploadLines.map((line, idx) => (
                <div
                  key={idx}
                  className="grid gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/20 p-3 sm:grid-cols-12"
                >
                  <div className="sm:col-span-3">
                    <FormField label="PO Line Link">
                      <Select
                        value={line.poItemId}
                        onChange={(e) => {
                          const poItemId = e.target.value;
                          const poItem = selectedPoDetail?.items.find((p) => p.id === poItemId);
                          setUploadLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx
                                ? {
                                    ...row,
                                    poItemId,
                                    productId: poItem?.productId ?? row.productId,
                                    description:
                                      row.description ||
                                      (poItem ? `${poItem.productSku} - ${poItem.productName}` : ""),
                                  }
                                : row
                            )
                          );
                        }}
                      >
                        <option value="">Unlinked / Custom</option>
                        {(selectedPoDetail?.items ?? []).map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.productSku} — {p.productName}
                          </option>
                        ))}
                      </Select>
                    </FormField>
                  </div>
                  <div className="sm:col-span-3">
                    <FormField label="Description" required>
                      <Input
                        value={line.description}
                        onChange={(e) =>
                          setUploadLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, description: e.target.value } : row
                            )
                          )
                        }
                        required
                      />
                    </FormField>
                  </div>
                  <div className="sm:col-span-2">
                    <FormField label="Qty" required>
                      <Input
                        type="number"
                        step="0.0001"
                        min="0.0001"
                        value={line.quantity}
                        onChange={(e) =>
                          setUploadLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, quantity: e.target.value } : row
                            )
                          )
                        }
                        required
                      />
                    </FormField>
                  </div>
                  <div className="sm:col-span-2">
                    <FormField label="Unit Price" required>
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        value={line.unitPrice}
                        onChange={(e) =>
                          setUploadLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, unitPrice: e.target.value } : row
                            )
                          )
                        }
                        required
                      />
                    </FormField>
                  </div>
                  <div className="sm:col-span-1">
                    <FormField label="Tax %">
                      <Input
                        type="number"
                        step="0.01"
                        min="0"
                        max="100"
                        value={line.taxRate}
                        onChange={(e) =>
                          setUploadLines((prev) =>
                            prev.map((row, rIdx) =>
                              rIdx === idx ? { ...row, taxRate: e.target.value } : row
                            )
                          )
                        }
                      />
                    </FormField>
                  </div>
                  <div className="flex items-end justify-end sm:col-span-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={uploadLines.length <= 1}
                      onClick={() =>
                        setUploadLines((prev) => prev.filter((_, rIdx) => rIdx !== idx))
                      }
                      aria-label="Remove line item"
                    >
                      <Trash2 className="h-4 w-4 text-[var(--danger)]" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap justify-end gap-6 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/30 px-4 py-2.5 text-sm">
              <span>
                Subtotal:{" "}
                <strong className="tabular-nums">
                  {formatCurrency(uploadTotalsPreview.subtotal, selectedPoDetail?.currency ?? "INR")}
                </strong>
              </span>
              <span>
                Tax:{" "}
                <strong className="tabular-nums">
                  {formatCurrency(uploadTotalsPreview.tax, selectedPoDetail?.currency ?? "INR")}
                </strong>
              </span>
              <span>
                Total:{" "}
                <strong className="tabular-nums text-[var(--primary)]">
                  {formatCurrency(uploadTotalsPreview.total, selectedPoDetail?.currency ?? "INR")}
                </strong>
              </span>
            </div>
          </div>
        </form>
      </Modal>

      {/* Invoice Detail & Three-Way Match Side-by-Side Viewer Modal */}
      <Modal
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={
          detail
            ? `Invoice ${detail.invoice.internalInvoiceNumber}`
            : "Invoice & Three-Way Match Details"
        }
        description={
          detail
            ? `Supplier Invoice ${detail.invoice.supplierInvoiceNumber} · PO ${detail.purchaseOrder?.poNumber ?? "—"}`
            : undefined
        }
        size="xl"
        footer={
          detail ? (
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                {canMatch &&
                !["FINANCE_APPROVED", "HANDED_OFF", "REJECTED"].includes(detail.invoice.status) ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={actionBusy === "match"}
                    onClick={() => void handleRunThreeWayMatch(detail.invoice.id)}
                    leftIcon={<ArrowRightLeft className="h-3.5 w-3.5" />}
                  >
                    Run 3-Way Match
                  </Button>
                ) : null}

                {canApprove &&
                !["FINANCE_APPROVED", "HANDED_OFF", "REJECTED"].includes(detail.invoice.status) ? (
                  <>
                    {detail.invoice.status === "MATCHED" ||
                    latestMatch?.matchStatus === "MATCHED" ||
                    latestMatch?.matchStatus === "OVERRIDDEN" ? (
                      <Button
                        variant="primary"
                        size="sm"
                        loading={actionBusy === "approve"}
                        onClick={() => void handleStandardApprove(detail.invoice.id)}
                        leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
                      >
                        Finance Approve
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => {
                          setOverrideError(null);
                          setOverrideReason("");
                          setOverrideOpen(true);
                        }}
                        leftIcon={<ShieldAlert className="h-3.5 w-3.5 text-amber-600" />}
                      >
                        Approve with Exception Override
                      </Button>
                    )}
                    <Button
                      variant="danger"
                      size="sm"
                      onClick={() => {
                        setRejectError(null);
                        setRejectReason("");
                        setRejectOpen(true);
                      }}
                      leftIcon={<XCircle className="h-3.5 w-3.5" />}
                    >
                      Reject
                    </Button>
                  </>
                ) : null}

                {canHandoff && detail.invoice.status === "FINANCE_APPROVED" ? (
                  <Button
                    variant="primary"
                    size="sm"
                    loading={actionBusy === "HANDOFF"}
                    onClick={() => void handleErpAction(detail.invoice.id, "HANDOFF")}
                    leftIcon={<Send className="h-3.5 w-3.5" />}
                  >
                    Hand Off to ERP
                  </Button>
                ) : null}

                {canHandoff &&
                (detail.invoice.status === "FINANCE_APPROVED" ||
                  detail.invoice.status === "HANDED_OFF") &&
                detail.invoice.paymentStatus !== "PAID" ? (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={actionBusy === "MARK_PAID"}
                    onClick={() => void handleErpAction(detail.invoice.id, "MARK_PAID")}
                    leftIcon={<Banknote className="h-3.5 w-3.5" />}
                  >
                    Mark Paid
                  </Button>
                ) : null}
              </div>

              <Button variant="outline" size="sm" onClick={() => setDetailOpen(false)}>
                Close
              </Button>
            </div>
          ) : undefined
        }
      >
        {detailLoading ? (
          <LoadingState message="Loading invoice & 3-way match comparison..." />
        ) : detailError && !detail ? (
          <ErrorState message={detailError} />
        ) : detail ? (
          <div className="space-y-5">
            {detailError ? (
              <ErrorState title="Action blocked" message={detailError} />
            ) : null}

            {/* Header Metadata */}
            <div className="grid gap-3 rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/30 p-4 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <p className="text-xs text-[var(--text-muted)]">Status & Payment</p>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  <StatusBadge status={detail.invoice.status} />
                  <StatusBadge status={detail.invoice.paymentStatus} />
                </div>
              </div>
              <div>
                <p className="text-xs text-[var(--text-muted)]">Supplier & GSTIN</p>
                <p className="mt-1 text-sm font-medium">{detail.supplier?.legalName ?? "—"}</p>
                <p className="text-xs text-[var(--text-muted)]">
                  Inv GSTIN: {detail.invoice.supplierGstin ?? "—"} (Master:{" "}
                  {detail.supplier?.gstin ?? "—"})
                </p>
              </div>
              <div>
                <p className="text-xs text-[var(--text-muted)]">Purchase Order & GRNs</p>
                <p className="mt-1 text-sm font-medium">
                  {detail.purchaseOrder?.poNumber ?? "—"} (
                  {detail.purchaseOrder?.status ?? "—"})
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  Posted GRNs:{" "}
                  {detail.postedGrns.length > 0
                    ? detail.postedGrns.map((g) => g.grnNumber).join(", ")
                    : "None posted"}
                </p>
              </div>
              <div>
                <p className="text-xs text-[var(--text-muted)]">Invoice Total & ERP Ref</p>
                <p className="mt-1 text-base font-bold tabular-nums">
                  {formatCurrency(detail.invoice.totalAmount, detail.invoice.currency)}
                </p>
                <p className="text-xs text-[var(--text-muted)]">
                  {detail.invoice.erpHandoffRef
                    ? `ERP: ${detail.invoice.erpHandoffRef}`
                    : `Due: ${formatDate(detail.invoice.dueDate)}`}
                </p>
              </div>
            </div>

            {/* Latest 3-Way Match Status Banner */}
            {latestMatch ? (
              <div
                className={`rounded-xl border p-4 ${
                  latestMatch.matchStatus === "MATCHED"
                    ? "border-emerald-200 bg-[var(--success-soft)] dark:border-emerald-900/60"
                    : latestMatch.matchStatus === "OVERRIDDEN"
                      ? "border-amber-200 bg-amber-50/70 dark:border-amber-900/60 dark:bg-amber-950/30"
                      : "border-red-200 bg-[var(--danger-soft)] dark:border-red-900/60"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    {latestMatch.matchStatus === "MATCHED" ? (
                      <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />
                    ) : (
                      <AlertTriangle className="h-4 w-4 text-[var(--danger)]" />
                    )}
                    <span className="text-sm font-semibold">
                      Latest 3-Way Match: {latestMatch.matchStatus.replace(/_/g, " ")}
                    </span>
                  </div>
                  <span className="text-xs text-[var(--text-muted)]">
                    Checked {formatDateTime(latestMatch.createdAt)}
                  </span>
                </div>

                {latestMatch.matchStatus === "OVERRIDDEN" && latestMatch.exceptionReason ? (
                  <p className="mt-2 text-xs">
                    <strong>Exception Override Reason:</strong> {latestMatch.exceptionReason}
                  </p>
                ) : null}

                {latestMatch.discrepancies.length > 0 ? (
                  <ul className="mt-2 space-y-1 text-xs">
                    {latestMatch.discrepancies.map((d, idx) => (
                      <li key={idx} className="flex items-start gap-2">
                        <Badge variant={d.severity === "HIGH" ? "danger" : "warning"}>
                          {d.type ?? "VARIANCE"}
                        </Badge>
                        <span>{d.message ?? d.description}</span>
                      </li>
                    ))}
                  </ul>
                ) : null}
              </div>
            ) : (
              <div className="rounded-xl border border-amber-200 bg-amber-50/60 px-4 py-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
                This invoice has not been 3-way matched yet. Click <strong>Run 3-Way Match</strong> to compare PO ordered quantities/prices, POSTED GRN accepted quantities, and billed amounts.
              </div>
            )}

            {/* Side-by-Side 3-Way Comparison Table */}
            <div className="space-y-2">
              <h3 className="text-sm font-semibold text-[var(--text)]">
                Three-Way Comparison: PO Ordered vs GRN Accepted vs Invoice Billed
              </h3>
              <div className="overflow-x-auto rounded-xl border border-[var(--border)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/70 text-[11px] uppercase tracking-wider text-[var(--text-muted)]">
                      <th className="px-3 py-2.5">Line Item</th>
                      <th className="px-3 py-2.5 text-right">PO Ordered</th>
                      <th className="px-3 py-2.5 text-right">GRN Accepted</th>
                      <th className="px-3 py-2.5 text-right">Invoice Billed</th>
                      <th className="px-3 py-2.5 text-right">Qty Var</th>
                      <th className="px-3 py-2.5 text-right">Price Var</th>
                      <th className="px-3 py-2.5 text-right">Tax Var</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {sideBySideRows.map((row) => (
                      <tr
                        key={row.id}
                        className={
                          row.hasVariance
                            ? "bg-red-50/40 dark:bg-red-950/20"
                            : "hover:bg-[var(--surface-muted)]/30"
                        }
                      >
                        <td className="px-3 py-2.5">
                          <p className="font-medium text-[var(--text)]">{row.description}</p>
                          <p className="text-[11px] text-[var(--text-muted)]">
                            {row.sku ? `SKU: ${row.sku}` : row.poMatched ? "Linked to PO" : "Unlinked"}
                          </p>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          {row.poMatched ? (
                            <div>
                              <p>{row.poOrderedQty.toFixed(2)} units</p>
                              <p className="text-[11px] text-[var(--text-muted)]">
                                @ {formatCurrency(row.poUnitPrice, detail.invoice.currency)}
                              </p>
                            </div>
                          ) : (
                            <span className="text-[var(--danger)]">Not on PO</span>
                          )}
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <span
                            className={
                              row.grnAcceptedQty === 0
                                ? "font-semibold text-[var(--danger)]"
                                : "font-medium"
                            }
                          >
                            {row.grnAcceptedQty.toFixed(2)} units
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <p>{row.invQty.toFixed(2)} units</p>
                          <p className="text-[11px] text-[var(--text-muted)]">
                            @ {formatCurrency(row.invPrice, detail.invoice.currency)} (Tax:{" "}
                            {formatCurrency(row.invTax, detail.invoice.currency)})
                          </p>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <span
                            className={
                              row.qtyVariance > 0
                                ? "font-semibold text-[var(--danger)]"
                                : "text-[var(--success)]"
                            }
                          >
                            {row.qtyVariance > 0 ? `+${row.qtyVariance.toFixed(2)}` : row.qtyVariance.toFixed(2)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <span
                            className={
                              Math.abs(row.priceVariance) > 0.0001
                                ? "font-semibold text-[var(--danger)]"
                                : "text-[var(--success)]"
                            }
                          >
                            {formatCurrency(row.priceVariance, detail.invoice.currency)}
                          </span>
                        </td>
                        <td className="px-3 py-2.5 text-right tabular-nums">
                          <span
                            className={
                              Math.abs(row.taxVariance) > 0.05
                                ? "font-semibold text-[var(--danger)]"
                                : "text-[var(--success)]"
                            }
                          >
                            {formatCurrency(row.taxVariance, detail.invoice.currency)}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {detail.documentRecord ? (
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/20 px-3 py-2 text-xs text-[var(--text-muted)]">
                Attached Document: <strong>{detail.documentRecord.fileName}</strong> (
                {detail.documentRecord.mimeType}, {detail.documentRecord.fileSizeBytes} bytes, SHA-256:{" "}
                <span className="font-mono">{detail.documentRecord.sha256Checksum.slice(0, 16)}...</span>)
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>

      {/* Controlled Exception Override Modal */}
      <Modal
        open={overrideOpen}
        onClose={() => setOverrideOpen(false)}
        title="Controlled Exception Override"
        description="Approving an invoice with 3-way match discrepancies requires an audited justification."
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setOverrideOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              type="submit"
              form="override-approve-form"
              loading={actionBusy === "override"}
            >
              Confirm Override & Approve
            </Button>
          </>
        }
      >
        <form id="override-approve-form" onSubmit={handleOverrideApprove} className="space-y-4">
          {overrideError ? <ErrorState title="Override rejected" message={overrideError} /> : null}
          <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-200">
            This action will mark the 3-way match record as <strong>OVERRIDDEN</strong>, record your user ID and reason in the immutable audit log, and schedule the invoice for payment.
          </div>
          <FormField
            label="Exception Override Reason (minimum 10 characters)"
            required
          >
            <Textarea
              rows={3}
              value={overrideReason}
              onChange={(e) => setOverrideReason(e.target.value)}
              placeholder="Explain why this variance is approved (e.g. Freight/rate revision approved per addendum PO-Rev2)..."
              required
            />
          </FormField>
        </form>
      </Modal>

      {/* Reject Invoice Modal */}
      <Modal
        open={rejectOpen}
        onClose={() => setRejectOpen(false)}
        title="Reject Invoice"
        description="Rejecting this invoice will notify the uploader and supplier."
        size="md"
        footer={
          <>
            <Button variant="outline" onClick={() => setRejectOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              type="submit"
              form="reject-invoice-form"
              loading={actionBusy === "reject"}
            >
              Reject Invoice
            </Button>
          </>
        }
      >
        <form id="reject-invoice-form" onSubmit={handleRejectInvoice} className="space-y-4">
          {rejectError ? <ErrorState title="Rejection failed" message={rejectError} /> : null}
          <FormField label="Rejection Reason" required>
            <Textarea
              rows={3}
              value={rejectReason}
              onChange={(e) => setRejectReason(e.target.value)}
              placeholder="Provide reason for rejecting this invoice..."
              required
            />
          </FormField>
        </form>
      </Modal>
    </div>
  );
}
