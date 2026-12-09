"use client";

import * as React from "react";
import Link from "next/link";
import {
  Building2,
  CheckCircle2,
  FileSpreadsheet,
  FileText,
  FileUp,
  Receipt,
  RefreshCw,
  Send,
  ShoppingCart,
  Store,
} from "lucide-react";
import { ApiClientError, apiFetch, extractCollection } from "@/lib/api-client";
import { hasPermission } from "@/lib/contracts/rbac";
import { calcLineTax, sumMoney } from "@/lib/decimal";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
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

type PortalTab = "rfqs" | "quotations" | "pos" | "invoices" | "profile";

interface SupplierProfile {
  id: string;
  supplierCode: string;
  legalName: string;
  tradeName?: string | null;
  gstin?: string | null;
  pan?: string | null;
  email: string;
  phone?: string | null;
  categories: string[];
  addresses: Array<Record<string, string>>;
  paymentTermsDays: number;
  verificationStatus: string;
  performanceScore: string | number;
  onTimeDeliveryRate: string | number;
  qualityRating: string | number;
}

interface PortalRfq {
  id: string;
  rfqNumber: string;
  prNumber?: string;
  title: string;
  currency?: string;
  requiredDeliveryDate?: string;
  submissionDeadline: string;
  status: string;
  myResponseStatus?: string;
  myQuotation?: {
    id: string;
    quoteNumber: string;
    totalLandedCost: string;
    status: string;
    submittedAt: string;
  } | null;
}

interface PortalRfqDetail extends PortalRfq {
  notes?: string | null;
  items: Array<{
    id: string;
    lineNumber: number;
    productId: string;
    sku: string;
    productName: string;
    defaultTaxRate: string | number;
    quantity: string | number;
    unit: string;
  }>;
  quotations: PortalQuotation[];
}

interface PortalQuotation {
  id: string;
  quoteNumber: string;
  rfqId: string;
  rfqNumber?: string;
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

interface PortalPurchaseOrder {
  id: string;
  poNumber: string;
  revisionNumber?: number;
  currency: string;
  totalAmount: string | number;
  expectedDeliveryDate: string;
  paymentTerms?: string;
  deliveryTerms?: string;
  status: string;
  issuedAt?: string | null;
  createdAt: string;
}

interface PortalInvoice {
  id: string;
  internalInvoiceNumber: string;
  supplierInvoiceNumber: string;
  purchaseOrderId: string;
  poNumber?: string;
  invoiceDate: string;
  dueDate: string;
  currency: string;
  totalAmount: string | number;
  status: string;
  paymentStatus: string;
}

interface SupplierDoc {
  id: string;
  documentType: string;
  fileName: string;
  fileSizeBytes: number;
  expiryDate?: string | null;
  verifiedAt?: string | null;
  createdAt: string;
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

function defaultValidUntil(): string {
  return new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export default function SupplierPortalPage() {
  const { user } = useSession();

  const canAccessPortal =
    user.role === "SUPPLIER" || hasPermission(user.role, "quotations:submit");

  const [activeTab, setActiveTab] = React.useState<PortalTab>("rfqs");
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  const [profile, setProfile] = React.useState<SupplierProfile | null>(null);
  const [rfqs, setRfqs] = React.useState<PortalRfq[]>([]);
  const [quotations, setQuotations] = React.useState<PortalQuotation[]>([]);
  const [purchaseOrders, setPurchaseOrders] = React.useState<PortalPurchaseOrder[]>([]);
  const [invoices, setInvoices] = React.useState<PortalInvoice[]>([]);
  const [docs, setDocs] = React.useState<SupplierDoc[]>([]);

  const [acknowledgingPoId, setAcknowledgingPoId] = React.useState<string | null>(null);

  // Submit Quotation Modal state
  const [quoteOpen, setQuoteOpen] = React.useState(false);
  const [quoteLoadingRfq, setQuoteLoadingRfq] = React.useState(false);
  const [quoteRfq, setQuoteRfq] = React.useState<PortalRfqDetail | null>(null);
  const [quoteLines, setQuoteLines] = React.useState<QuoteLineDraft[]>([]);
  const [quoteFreight, setQuoteFreight] = React.useState("0");
  const [quoteCharges, setQuoteCharges] = React.useState("0");
  const [quoteLeadDays, setQuoteLeadDays] = React.useState("7");
  const [quotePaymentTerms, setQuotePaymentTerms] = React.useState("Net 30 Days");
  const [quoteWarranty, setQuoteWarranty] = React.useState("12");
  const [quoteValidUntil, setQuoteValidUntil] = React.useState(defaultValidUntil);
  const [quoteNotes, setQuoteNotes] = React.useState("");
  const [quoteSaving, setQuoteSaving] = React.useState(false);
  const [quoteError, setQuoteError] = React.useState<string | null>(null);

  // Profile Edit state
  const [editTradeName, setEditTradeName] = React.useState("");
  const [editEmail, setEditEmail] = React.useState("");
  const [editPhone, setEditPhone] = React.useState("");
  const [editCity, setEditCity] = React.useState("");
  const [editState, setEditState] = React.useState("");
  const [editPin, setEditPin] = React.useState("");
  const [profileSaving, setProfileSaving] = React.useState(false);

  // Document Upload state
  const [docType, setDocType] = React.useState("GST_CERTIFICATE");
  const [docFile, setDocFile] = React.useState<File | null>(null);
  const [docExpiry, setDocExpiry] = React.useState("");
  const [docUploading, setDocUploading] = React.useState(false);

  const loadPortalData = React.useCallback(async () => {
    if (!canAccessPortal) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [supRes, rfqRes, quotesRes, posRes, invRes] = await Promise.all([
        apiFetch<unknown>("/api/v1/suppliers").catch((err) => {
          if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) {
            return [];
          }
          throw err;
        }),
        apiFetch<unknown>("/api/v1/rfqs?pageSize=100").catch((err) => {
          if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) {
            return [];
          }
          throw err;
        }),
        apiFetch<unknown>("/api/v1/quotations?pageSize=100").catch((err) => {
          if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) {
            return null;
          }
          throw err;
        }),
        apiFetch<unknown>("/api/v1/purchase-orders?pageSize=100").catch((err) => {
          if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) {
            return [];
          }
          throw err;
        }),
        apiFetch<unknown>("/api/v1/invoices?pageSize=100").catch((err) => {
          if (err instanceof ApiClientError && (err.status === 403 || err.status === 404)) {
            return [];
          }
          throw err;
        }),
      ]);

      const supList = extractCollection<SupplierProfile>(supRes, ["suppliers", "items"]);
      const ownSup = supList[0] ?? null;
      setProfile(ownSup);

      if (ownSup) {
        const addr = ownSup.addresses?.[0] ?? {};
        setEditTradeName(ownSup.tradeName ?? "");
        setEditEmail(ownSup.email);
        setEditPhone(ownSup.phone ?? "");
        setEditCity(addr.city ?? "");
        setEditState(addr.state ?? "");
        setEditPin(addr.pin ?? "");

        try {
          const docRes = await apiFetch<unknown>(`/api/v1/suppliers/${ownSup.id}/documents`);
          setDocs(extractCollection<SupplierDoc>(docRes, ["documents", "items"]));
        } catch {
          setDocs([]);
        }
      }

      const rfqList = extractCollection<PortalRfq>(rfqRes, ["rfqs", "items"]);
      setRfqs(rfqList);

      if (quotesRes !== null) {
        setQuotations(extractCollection<PortalQuotation>(quotesRes, ["quotations", "items"]));
      } else {
        // Fallback: aggregate supplier's own quotations from invited RFQs
        const rfqDetails = await Promise.all(
          rfqList
            .filter((r) => r.myResponseStatus === "QUOTED" || r.myQuotation)
            .map((r) =>
              apiFetch<PortalRfqDetail>(`/api/v1/rfqs/${r.id}`).catch(() => null)
            )
        );
        const aggregated: PortalQuotation[] = [];
        for (const d of rfqDetails) {
          if (d && Array.isArray(d.quotations)) {
            for (const q of d.quotations) {
              aggregated.push({ ...q, rfqNumber: d.rfqNumber });
            }
          }
        }
        setQuotations(aggregated);
      }

      setPurchaseOrders(
        extractCollection<PortalPurchaseOrder>(posRes, ["purchaseOrders", "items"])
      );
      setInvoices(extractCollection<PortalInvoice>(invRes, ["invoices", "items"]));
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Unable to load Supplier Portal data."
      );
    } finally {
      setLoading(false);
    }
  }, [canAccessPortal]);

  const autoOpenedRef = React.useRef<string | null>(null);

  React.useEffect(() => {
    void loadPortalData();
  }, [loadPortalData]);

  React.useEffect(() => {
    if (typeof window === "undefined" || rfqs.length === 0) return;
    const params = new URLSearchParams(window.location.search);
    const targetRfqId = params.get("rfqId");
    if (!targetRfqId || autoOpenedRef.current === targetRfqId) return;
    const matched = rfqs.find((r) => r.id === targetRfqId);
    if (matched && (matched.status === "PUBLISHED" || matched.status === "EVALUATION")) {
      autoOpenedRef.current = targetRfqId;
      void openSubmitQuoteModal(matched);
    }
  }, [rfqs]);

  async function openSubmitQuoteModal(rfq: PortalRfq) {
    setQuoteOpen(true);
    setQuoteLoadingRfq(true);
    setQuoteError(null);
    setQuoteFreight("0");
    setQuoteCharges("0");
    setQuoteLeadDays("7");
    setQuotePaymentTerms(
      profile ? `Net ${profile.paymentTermsDays} Days` : "Net 30 Days"
    );
    setQuoteWarranty("12");
    setQuoteValidUntil(defaultValidUntil());
    setQuoteNotes("");

    try {
      const detail = await apiFetch<PortalRfqDetail>(`/api/v1/rfqs/${rfq.id}`);
      setQuoteRfq(detail);
      setQuoteLines(
        (detail.items ?? []).map((item) => ({
          requisitionItemId: item.id,
          productId: item.productId,
          sku: item.sku,
          productName: item.productName,
          unit: item.unit,
          quantity: String(item.quantity),
          unitPrice: "",
          taxRate: String(item.defaultTaxRate ?? "18"),
        }))
      );
    } catch (err) {
      setQuoteError(
        err instanceof ApiClientError ? err.message : "Unable to load RFQ line items."
      );
    } finally {
      setQuoteLoadingRfq(false);
    }
  }

  const quotePreview = React.useMemo(() => {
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

  async function handleSubmitQuote(e: React.FormEvent) {
    e.preventDefault();
    if (!quoteRfq) return;
    setQuoteSaving(true);
    setQuoteError(null);
    try {
      const created = await apiFetch<{ quoteNumber: string; totalLandedCost: string }>(
        `/api/v1/rfqs/${quoteRfq.id}/quotations`,
        {
          method: "POST",
          json: {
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

      setQuoteOpen(false);
      setBanner(
        `Quotation ${created.quoteNumber} submitted successfully (Total Landed Cost: ${formatCurrency(
          created.totalLandedCost,
          quoteRfq.currency ?? "INR"
        )}).`
      );
      await loadPortalData();
    } catch (err) {
      setQuoteError(
        err instanceof ApiClientError ? err.message : "Failed to submit quotation."
      );
    } finally {
      setQuoteSaving(false);
    }
  }

  async function handleAcknowledgePo(po: PortalPurchaseOrder) {
    setAcknowledgingPoId(po.id);
    setError(null);
    try {
      await apiFetch(`/api/v1/purchase-orders/${po.id}/acknowledge`, {
        method: "POST",
      });
      setBanner(`Purchase Order ${po.poNumber} acknowledged.`);
      await loadPortalData();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to acknowledge purchase order."
      );
    } finally {
      setAcknowledgingPoId(null);
    }
  }

  async function handleSaveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (!profile) return;
    setProfileSaving(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/suppliers/${profile.id}`, {
        method: "PATCH",
        json: {
          tradeName: editTradeName.trim() || null,
          email: editEmail.trim(),
          phone: editPhone.trim() || null,
          addresses: [
            {
              ...(profile.addresses?.[0] ?? { type: "HEAD_OFFICE" }),
              city: editCity.trim(),
              state: editState.trim(),
              pin: editPin.trim(),
            },
          ],
        },
      });
      setBanner("Supplier contact & address profile updated.");
      await loadPortalData();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Unable to update profile."
      );
    } finally {
      setProfileSaving(false);
    }
  }

  async function handleUploadDoc(e: React.FormEvent) {
    e.preventDefault();
    if (!profile || !docFile) return;
    setDocUploading(true);
    setError(null);
    try {
      const formData = new FormData();
      formData.append("file", docFile);
      formData.append("documentType", docType);
      if (docExpiry) formData.append("expiryDate", docExpiry);

      await apiFetch(`/api/v1/suppliers/${profile.id}/documents`, {
        method: "POST",
        body: formData,
      });
      setDocFile(null);
      setDocExpiry("");
      setBanner("Compliance document uploaded for buyer review.");
      await loadPortalData();
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Failed to upload document."
      );
    } finally {
      setDocUploading(false);
    }
  }

  if (!canAccessPortal) {
    return (
      <ErrorState
        title="Supplier Portal restricted"
        message="This portal is dedicated to registered supplier accounts."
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

  const rfqColumns: DataTableColumn<PortalRfq>[] = [
    {
      key: "rfqNumber",
      header: "RFQ",
      render: (row) => (
        <div className="space-y-0.5">
          <div className="flex items-center gap-2">
            <span className="font-mono text-xs font-semibold text-[var(--primary)]">
              {row.rfqNumber}
            </span>
            <span className="font-medium text-[var(--text)]">{row.title}</span>
          </div>
          <p className="text-xs text-[var(--text-muted)]">
            PR: {row.prNumber ?? "—"} · Currency: {row.currency ?? "INR"}
          </p>
        </div>
      ),
    },
    {
      key: "deadline",
      header: "Submission Deadline",
      render: (row) => (
        <span className="text-xs text-[var(--text-muted)]">
          {formatDateTime(row.submissionDeadline)}
        </span>
      ),
    },
    {
      key: "rfqStatus",
      header: "RFQ Status",
      render: (row) => <StatusBadge status={row.status} />,
    },
    {
      key: "myResponse",
      header: "My Response",
      render: (row) => (
        <StatusBadge
          status={row.myResponseStatus ?? "INVITED"}
          label={row.myResponseStatus === "QUOTED" ? "Quoted" : row.myResponseStatus}
        />
      ),
    },
    {
      key: "actions",
      header: "Action",
      align: "right",
      render: (row) => {
        const deadlinePassed = new Date() > new Date(row.submissionDeadline);
        const canSubmit =
          (row.status === "PUBLISHED" || row.status === "EVALUATION") && !deadlinePassed;
        return canSubmit ? (
          <Button
            variant="primary"
            size="sm"
            onClick={() => void openSubmitQuoteModal(row)}
            leftIcon={<Send className="h-3.5 w-3.5" />}
          >
            {row.myResponseStatus === "QUOTED" ? "Submit Revised Quote" : "Submit Quotation"}
          </Button>
        ) : (
          <span className="text-xs text-[var(--text-subtle)]">
            {row.status === "DRAFT"
              ? "Awaiting publish"
              : deadlinePassed
                ? "Deadline closed"
                : row.status}
          </span>
        );
      },
    },
  ];

  const quoteColumns: DataTableColumn<PortalQuotation>[] = [
    {
      key: "quoteNumber",
      header: "Quote #",
      render: (row) => (
        <span className="font-mono text-xs font-semibold text-[var(--primary)]">
          {row.quoteNumber}
        </span>
      ),
    },
    {
      key: "rfq",
      header: "RFQ Ref",
      render: (row) => (
        <span className="font-mono text-xs text-[var(--text)]">
          {row.rfqNumber ?? row.rfqId.slice(0, 8)}
        </span>
      ),
    },
    {
      key: "landed",
      header: "Total Landed Cost",
      align: "right",
      render: (row) => (
        <span className="font-semibold tabular-nums text-[var(--text)]">
          {formatCurrency(row.totalLandedCost, row.currency)}
        </span>
      ),
    },
    {
      key: "lead",
      header: "Lead Time & Terms",
      render: (row) => (
        <span className="text-xs text-[var(--text-muted)]">
          {row.deliveryLeadDays}d · {row.paymentTerms}
        </span>
      ),
    },
    {
      key: "validUntil",
      header: "Valid Until",
      render: (row) => (
        <span className="text-xs text-[var(--text-muted)]">{formatDate(row.validUntil)}</span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => <StatusBadge status={row.status} />,
    },
  ];

  const poColumns: DataTableColumn<PortalPurchaseOrder>[] = [
    {
      key: "poNumber",
      header: "PO Number",
      render: (row) => (
        <span className="font-mono text-xs font-semibold text-[var(--primary)]">
          {row.poNumber}
          {row.revisionNumber && row.revisionNumber > 1 ? ` (Rev ${row.revisionNumber})` : ""}
        </span>
      ),
    },
    {
      key: "expectedDelivery",
      header: "Expected Delivery",
      render: (row) => (
        <span className="text-xs text-[var(--text-muted)]">
          {formatDate(row.expectedDeliveryDate)}
        </span>
      ),
    },
    {
      key: "total",
      header: "PO Total",
      align: "right",
      render: (row) => (
        <span className="font-semibold tabular-nums text-[var(--text)]">
          {formatCurrency(row.totalAmount, row.currency)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => <StatusBadge status={row.status} />,
    },
    {
      key: "action",
      header: "Action",
      align: "right",
      render: (row) =>
        row.status === "ISSUED" ? (
          <Button
            variant="primary"
            size="sm"
            loading={acknowledgingPoId === row.id}
            onClick={() => void handleAcknowledgePo(row)}
            leftIcon={<CheckCircle2 className="h-3.5 w-3.5" />}
          >
            Acknowledge PO
          </Button>
        ) : (
          <span className="text-xs text-[var(--text-subtle)]">
            {row.status === "ACKNOWLEDGED" ? "Acknowledged" : "—"}
          </span>
        ),
    },
  ];

  const invoiceColumns: DataTableColumn<PortalInvoice>[] = [
    {
      key: "supplierInvoiceNumber",
      header: "Supplier Invoice #",
      render: (row) => (
        <div>
          <p className="font-mono text-xs font-semibold text-[var(--text)]">
            {row.supplierInvoiceNumber}
          </p>
          <p className="font-mono text-[11px] text-[var(--text-subtle)]">
            Internal: {row.internalInvoiceNumber}
          </p>
        </div>
      ),
    },
    {
      key: "dates",
      header: "Invoice / Due Date",
      render: (row) => (
        <span className="text-xs text-[var(--text-muted)]">
          {formatDate(row.invoiceDate)} · Due {formatDate(row.dueDate)}
        </span>
      ),
    },
    {
      key: "amount",
      header: "Total Amount",
      align: "right",
      render: (row) => (
        <span className="font-semibold tabular-nums text-[var(--text)]">
          {formatCurrency(row.totalAmount, row.currency)}
        </span>
      ),
    },
    {
      key: "status",
      header: "Match Status",
      render: (row) => <StatusBadge status={row.status} />,
    },
    {
      key: "paymentStatus",
      header: "Payment Status",
      render: (row) => <StatusBadge status={row.paymentStatus} />,
    },
  ];

  const pendingRfqCount = rfqs.filter(
    (r) =>
      (r.status === "PUBLISHED" || r.status === "EVALUATION") &&
      r.myResponseStatus !== "QUOTED"
  ).length;
  const openPoCount = purchaseOrders.filter((p) => p.status === "ISSUED").length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
              Supplier Portal
            </h1>
            {profile ? <StatusBadge status={profile.verificationStatus} /> : null}
          </div>
          <p className="text-sm text-[var(--text-muted)]">
            {profile
              ? `${profile.legalName} (${profile.supplierCode}) · GSTIN: ${profile.gstin || "—"}`
              : `External vendor workspace for ${user.tenantName}`}
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          loading={loading}
          onClick={() => void loadPortalData()}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
        >
          Refresh Portal
        </Button>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}
      {error ? <ErrorState message={error} onRetry={() => void loadPortalData()} /> : null}

      {/* Portal KPIs */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Assigned RFQs</p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">{rfqs.length}</p>
              <p className="text-xs text-[var(--text-subtle)]">
                {pendingRfqCount} awaiting your quote
              </p>
            </div>
            <div className="rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
              <FileSpreadsheet className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">
                Submitted Quotations
              </p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                {quotations.length}
              </p>
              <p className="text-xs text-[var(--text-subtle)]">Scoped to your account</p>
            </div>
            <div className="rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
              <FileText className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Purchase Orders</p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                {purchaseOrders.length}
              </p>
              <p className="text-xs text-[var(--text-subtle)]">
                {openPoCount} awaiting acknowledgement
              </p>
            </div>
            <div className="rounded-lg bg-[var(--warning-soft)] p-2 text-[var(--warning)]">
              <ShoppingCart className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">
                Vendor Performance
              </p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                {profile ? `${Number(profile.performanceScore).toFixed(1)}%` : "—"}
              </p>
              <p className="text-xs text-[var(--text-subtle)]">
                {invoices.length} invoice(s) tracked
              </p>
            </div>
            <div className="rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
              <Store className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Navigation Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-[var(--border)] pb-3">
        {(
          [
            { id: "rfqs", label: `Assigned RFQs (${rfqs.length})`, icon: FileSpreadsheet },
            { id: "quotations", label: `My Quotations (${quotations.length})`, icon: FileText },
            { id: "pos", label: `Purchase Orders (${purchaseOrders.length})`, icon: ShoppingCart },
            { id: "invoices", label: `Invoices (${invoices.length})`, icon: Receipt },
            { id: "profile", label: "Company Profile & KYC", icon: Building2 },
          ] as const
        ).map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <Button
              key={tab.id}
              variant={active ? "primary" : "outline"}
              size="sm"
              onClick={() => setActiveTab(tab.id)}
              leftIcon={<Icon className="h-3.5 w-3.5" />}
            >
              {tab.label}
            </Button>
          );
        })}
      </div>

      {/* Tab Content */}
      {activeTab === "rfqs" ? (
        <DataTable
          columns={rfqColumns}
          data={rfqs}
          keyExtractor={(r) => r.id}
          loading={loading}
          emptyTitle="No RFQs assigned yet"
          emptyDescription="When a buyer invites your organization to an RFQ, it will appear here."
        />
      ) : null}

      {activeTab === "quotations" ? (
        <DataTable
          columns={quoteColumns}
          data={quotations}
          keyExtractor={(q) => q.id}
          loading={loading}
          emptyTitle="No quotations submitted"
          emptyDescription="Submit a quotation from the Assigned RFQs tab to track its status here."
        />
      ) : null}

      {activeTab === "pos" ? (
        <DataTable
          columns={poColumns}
          data={purchaseOrders}
          keyExtractor={(po) => po.id}
          loading={loading}
          emptyTitle="No Purchase Orders issued yet"
          emptyDescription="Awarded RFQs will generate Purchase Orders here for your acknowledgement."
        />
      ) : null}

      {activeTab === "invoices" ? (
        <DataTable
          columns={invoiceColumns}
          data={invoices}
          keyExtractor={(inv) => inv.id}
          loading={loading}
          emptyTitle="No invoices recorded yet"
          emptyDescription="Invoices submitted against your Purchase Orders and their payment status will appear here."
        />
      ) : null}

      {activeTab === "profile" ? (
        profile ? (
          <div className="grid gap-6 lg:grid-cols-12">
            <Card className="lg:col-span-6">
              <CardHeader>
                <CardTitle>Contact &amp; Address Profile</CardTitle>
                <CardDescription>
                  Update your trade name, contact details, and registered address.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <form onSubmit={handleSaveProfile} className="space-y-4">
                  <FormField label="Trade Name">
                    <Input
                      value={editTradeName}
                      onChange={(e) => setEditTradeName(e.target.value)}
                    />
                  </FormField>
                  <div className="grid gap-3 sm:grid-cols-2">
                    <FormField label="Contact Email" required>
                      <Input
                        type="email"
                        required
                        value={editEmail}
                        onChange={(e) => setEditEmail(e.target.value)}
                      />
                    </FormField>
                    <FormField label="Phone">
                      <Input
                        value={editPhone}
                        onChange={(e) => setEditPhone(e.target.value)}
                      />
                    </FormField>
                  </div>
                  <div className="grid gap-3 sm:grid-cols-3">
                    <FormField label="City">
                      <Input
                        value={editCity}
                        onChange={(e) => setEditCity(e.target.value)}
                      />
                    </FormField>
                    <FormField label="State">
                      <Input
                        value={editState}
                        onChange={(e) => setEditState(e.target.value)}
                      />
                    </FormField>
                    <FormField label="PIN">
                      <Input
                        value={editPin}
                        onChange={(e) => setEditPin(e.target.value)}
                      />
                    </FormField>
                  </div>
                  <Button type="submit" variant="primary" size="sm" loading={profileSaving}>
                    Save Contact Profile
                  </Button>
                </form>
              </CardContent>
            </Card>

            <Card className="lg:col-span-6">
              <CardHeader>
                <CardTitle>Compliance KYC Documents</CardTitle>
                <CardDescription>
                  Upload GSTIN, PAN, and quality certificates for procurement verification.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                <form onSubmit={handleUploadDoc} className="grid gap-3 md:grid-cols-12 md:items-end">
                  <div className="md:col-span-4">
                    <FormField label="Type">
                      <Select
                        value={docType}
                        onChange={(e) => setDocType(e.target.value)}
                        options={[
                          { label: "GST Certificate", value: "GST_CERTIFICATE" },
                          { label: "PAN Card", value: "PAN_CARD" },
                          { label: "Bank Proof", value: "BANK_CANCELLED_CHEQUE" },
                          { label: "ISO Certificate", value: "ISO_CERTIFICATE" },
                          { label: "Other", value: "OTHER" },
                        ]}
                      />
                    </FormField>
                  </div>
                  <div className="md:col-span-5">
                    <FormField label="File">
                      <Input
                        type="file"
                        required
                        className="truncate text-xs file:mr-2 file:rounded-md file:border-0 file:bg-[var(--surface-muted)] file:px-2 file:py-1 file:text-xs file:font-medium"
                        onChange={(e) => setDocFile(e.target.files?.[0] ?? null)}
                      />
                    </FormField>
                  </div>
                  <div className="md:col-span-3">
                    <Button
                      type="submit"
                      variant="primary"
                      size="md"
                      loading={docUploading}
                      className="w-full"
                      leftIcon={<FileUp className="h-4 w-4" />}
                    >
                      Upload
                    </Button>
                  </div>
                </form>

                {docs.length === 0 ? (
                  <EmptyState
                    title="No compliance documents uploaded"
                    description="Attach your GST and bank documents above."
                  />
                ) : (
                  <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
                    {docs.map((doc) => (
                      <div
                        key={doc.id}
                        className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                      >
                        <div>
                          <div className="flex items-center gap-2">
                            <Badge variant="info">{doc.documentType}</Badge>
                            <span className="font-medium text-[var(--text)]">
                              {doc.fileName}
                            </span>
                          </div>
                          <p className="text-[11px] text-[var(--text-subtle)]">
                            Uploaded {formatDateTime(doc.createdAt)}
                          </p>
                        </div>
                        <StatusBadge status={doc.verifiedAt ? "VERIFIED" : "PENDING"} />
                      </div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        ) : (
          <EmptyState
            title="Supplier profile not linked"
            description="Your user account does not have a linked supplier profile."
          />
        )
      ) : null}

      {/* Submit Quotation Modal */}
      <Modal
        open={quoteOpen}
        onClose={() => setQuoteOpen(false)}
        title={
          quoteRfq
            ? `Submit Quotation — ${quoteRfq.rfqNumber}`
            : "Submit Quotation"
        }
        description="Enter your unit prices, tax rates, freight, and delivery schedule."
        size="xl"
      >
        {quoteLoadingRfq ? (
          <LoadingState compact message="Loading RFQ line items..." />
        ) : (
          <form onSubmit={handleSubmitQuote} className="space-y-4">
            {quoteError ? <ErrorState message={quoteError} /> : null}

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
                            placeholder="0.00"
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
                          {formatCurrency(calc.lineTotal, quoteRfq?.currency ?? "INR")}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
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
              <FormField label="Delivery Lead Days" required>
                <Input
                  type="number"
                  min="1"
                  required
                  value={quoteLeadDays}
                  onChange={(e) => setQuoteLeadDays(e.target.value)}
                />
              </FormField>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <FormField label="Payment Terms" required>
                <Input
                  required
                  value={quotePaymentTerms}
                  onChange={(e) => setQuotePaymentTerms(e.target.value)}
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
              <FormField label="Quote Valid Until" required>
                <Input
                  type="date"
                  required
                  value={quoteValidUntil}
                  onChange={(e) => setQuoteValidUntil(e.target.value)}
                />
              </FormField>
            </div>

            <FormField label="Notes / Commercial Remarks">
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
                    {formatCurrency(quotePreview.subtotal, quoteRfq?.currency ?? "INR")}
                  </strong>
                </span>
                <span>
                  Tax:{" "}
                  <strong className="text-[var(--text)]">
                    {formatCurrency(quotePreview.tax, quoteRfq?.currency ?? "INR")}
                  </strong>
                </span>
              </div>
              <div className="text-sm font-bold tabular-nums text-[var(--primary)]">
                Total Landed Cost:{" "}
                {formatCurrency(quotePreview.totalLanded, quoteRfq?.currency ?? "INR")}
              </div>
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button variant="outline" onClick={() => setQuoteOpen(false)}>
                Cancel
              </Button>
              <Button type="submit" variant="primary" loading={quoteSaving}>
                Submit Quotation
              </Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
