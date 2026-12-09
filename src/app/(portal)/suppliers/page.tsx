"use client";

import * as React from "react";
import Link from "next/link";
import {
  Award,
  Building2,
  CheckCircle2,
  FileCheck,
  FileUp,
  Plus,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  XCircle,
} from "lucide-react";
import {
  ApiClientError,
  apiFetch,
  apiFetchWithMeta,
  extractCollection,
} from "@/lib/api-client";
import { SUPPLIER_VERIFICATION_STATUSES } from "@/lib/contracts/enums";
import { hasPermission } from "@/lib/contracts/rbac";
import { formatDate, formatDateTime } from "@/lib/format";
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

interface SupplierAddress {
  type?: string;
  line1?: string;
  city?: string;
  state?: string;
  pin?: string;
  country?: string;
  [key: string]: string | undefined;
}

interface SupplierRecord {
  id: string;
  supplierCode: string;
  legalName: string;
  tradeName?: string | null;
  gstin?: string | null;
  pan?: string | null;
  email: string;
  phone?: string | null;
  categories: string[];
  addresses: SupplierAddress[];
  bankDetails: Record<string, string>;
  paymentTermsDays: number;
  verificationStatus: string;
  performanceScore: string | number;
  onTimeDeliveryRate: string | number;
  qualityRating: string | number;
  createdAt: string;
  updatedAt: string;
}

interface SupplierDocumentRecord {
  id: string;
  supplierId: string;
  documentType: string;
  documentRecordId: string;
  verifiedBy?: string | null;
  verifiedAt?: string | null;
  expiryDate?: string | null;
  createdAt: string;
  fileName: string;
  mimeType: string;
  fileSizeBytes: number;
  sha256Checksum: string;
  storageKey: string;
}

interface CategoryRecord {
  id: string;
  code: string;
  name: string;
}

const DOC_TYPE_OPTIONS = [
  { label: "GST Registration Certificate", value: "GST_CERTIFICATE" },
  { label: "PAN Card Copy", value: "PAN_CARD" },
  { label: "Cancelled Cheque / Bank Proof", value: "BANK_CANCELLED_CHEQUE" },
  { label: "ISO Quality Certificate", value: "ISO_CERTIFICATE" },
  { label: "MSME / Udyam Certificate", value: "MSME_CERTIFICATE" },
  { label: "Compliance / Other Document", value: "OTHER" },
];

function toNum(value: string | number | null | undefined): number {
  const n = typeof value === "string" ? Number(value) : Number(value ?? 0);
  return Number.isFinite(n) ? n : 0;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export default function SuppliersPage() {
  const { user } = useSession();

  const canRead = hasPermission(user.role, "suppliers:read");
  const canManage = hasPermission(user.role, "suppliers:manage");
  const canVerify = hasPermission(user.role, "suppliers:verify");
  const isSupplier = user.role === "SUPPLIER";

  const [suppliersList, setSuppliersList] = React.useState<SupplierRecord[]>([]);
  const [categoriesList, setCategoriesList] = React.useState<CategoryRecord[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [page, setPage] = React.useState(1);
  const pageSize = 20;
  const [total, setTotal] = React.useState(0);

  // Register Supplier Modal state
  const [registerOpen, setRegisterOpen] = React.useState(false);
  const [registerSaving, setRegisterSaving] = React.useState(false);
  const [registerError, setRegisterError] = React.useState<string | null>(null);
  const [regSupplierCode, setRegSupplierCode] = React.useState("");
  const [regLegalName, setRegLegalName] = React.useState("");
  const [regTradeName, setRegTradeName] = React.useState("");
  const [regGstin, setRegGstin] = React.useState("");
  const [regPan, setRegPan] = React.useState("");
  const [regEmail, setRegEmail] = React.useState("");
  const [regPhone, setRegPhone] = React.useState("");
  const [regPaymentTerms, setRegPaymentTerms] = React.useState("30");
  const [regCategoriesText, setRegCategoriesText] = React.useState("");
  const [regAddressLine1, setRegAddressLine1] = React.useState("");
  const [regCity, setRegCity] = React.useState("");
  const [regState, setRegState] = React.useState("");
  const [regPin, setRegPin] = React.useState("");
  const [regBankName, setRegBankName] = React.useState("");
  const [regBankAccount, setRegBankAccount] = React.useState("");
  const [regBankIfsc, setRegBankIfsc] = React.useState("");

  // Detail / Verification / Docs Modal state
  const [selectedSupplier, setSelectedSupplier] = React.useState<SupplierRecord | null>(null);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [documents, setDocuments] = React.useState<SupplierDocumentRecord[]>([]);
  const [verifyNotes, setVerifyNotes] = React.useState("");
  const [verifyingAction, setVerifyingAction] = React.useState<string | null>(null);
  const [detailError, setDetailError] = React.useState<string | null>(null);

  // Document attachment form inside Detail Modal
  const [docType, setDocType] = React.useState("GST_CERTIFICATE");
  const [docExpiry, setDocExpiry] = React.useState("");
  const [docFile, setDocFile] = React.useState<File | null>(null);
  const [docFileName, setDocFileName] = React.useState("");
  const [docUploading, setDocUploading] = React.useState(false);

  // Edit Supplier Profile Modal (contact/address or full edit)
  const [editOpen, setEditOpen] = React.useState(false);
  const [editSaving, setEditSaving] = React.useState(false);
  const [editError, setEditError] = React.useState<string | null>(null);
  const [editTradeName, setEditTradeName] = React.useState("");
  const [editEmail, setEditEmail] = React.useState("");
  const [editPhone, setEditPhone] = React.useState("");
  const [editCity, setEditCity] = React.useState("");
  const [editState, setEditState] = React.useState("");
  const [editPin, setEditPin] = React.useState("");
  const [editPaymentTerms, setEditPaymentTerms] = React.useState("30");

  React.useEffect(() => {
    if (search === debouncedSearch) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, debouncedSearch]);

  const loadSuppliers = React.useCallback(async () => {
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
      if (statusFilter) params.set("verificationStatus", statusFilter);

      const { data, meta } = await apiFetchWithMeta<unknown>(
        `/api/v1/suppliers?${params.toString()}`
      );
      const list = extractCollection<SupplierRecord>(data, ["suppliers", "items"]);
      setSuppliersList(list);
      setTotal(meta.pagination?.total ?? list.length);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Unable to load supplier directory."
      );
    } finally {
      setLoading(false);
    }
  }, [canRead, page, pageSize, debouncedSearch, statusFilter]);

  const loadCategories = React.useCallback(async () => {
    if (isSupplier || !hasPermission(user.role, "requisitions:read")) return;
    try {
      const data = await apiFetch<unknown>("/api/v1/categories");
      setCategoriesList(extractCollection<CategoryRecord>(data, ["categories", "items"]));
    } catch {
      // Optional helper list for category chips
    }
  }, [isSupplier, user.role]);

  React.useEffect(() => {
    void loadSuppliers();
  }, [loadSuppliers]);

  React.useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  async function openSupplierDetail(supplier: SupplierRecord) {
    setSelectedSupplier(supplier);
    setVerifyNotes("");
    setDetailError(null);
    setDocFile(null);
    setDocFileName("");
    setDocExpiry("");
    setDetailLoading(true);
    try {
      const detail = await apiFetch<SupplierRecord & { documents?: SupplierDocumentRecord[] }>(
        `/api/v1/suppliers/${supplier.id}`
      );
      setSelectedSupplier(detail);
      setDocuments(Array.isArray(detail.documents) ? detail.documents : []);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError ? err.message : "Unable to load supplier details."
      );
      setDocuments([]);
    } finally {
      setDetailLoading(false);
    }
  }

  function resetRegisterForm() {
    setRegSupplierCode("");
    setRegLegalName("");
    setRegTradeName("");
    setRegGstin("");
    setRegPan("");
    setRegEmail("");
    setRegPhone("");
    setRegPaymentTerms("30");
    setRegCategoriesText("");
    setRegAddressLine1("");
    setRegCity("");
    setRegState("");
    setRegPin("");
    setRegBankName("");
    setRegBankAccount("");
    setRegBankIfsc("");
    setRegisterError(null);
  }

  async function handleRegisterSubmit(e: React.FormEvent) {
    e.preventDefault();
    setRegisterSaving(true);
    setRegisterError(null);
    try {
      const categories = regCategoriesText
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean);

      const addresses: SupplierAddress[] =
        regCity || regState || regPin || regAddressLine1
          ? [
              {
                type: "HEAD_OFFICE",
                ...(regAddressLine1.trim() ? { line1: regAddressLine1.trim() } : {}),
                ...(regCity.trim() ? { city: regCity.trim() } : {}),
                ...(regState.trim() ? { state: regState.trim() } : {}),
                ...(regPin.trim() ? { pin: regPin.trim() } : {}),
                country: "India",
              },
            ]
          : [];

      const bankDetails: Record<string, string> = {};
      if (regBankName.trim()) bankDetails.bankName = regBankName.trim();
      if (regBankAccount.trim()) bankDetails.accountNumber = regBankAccount.trim();
      if (regBankIfsc.trim()) bankDetails.ifsc = regBankIfsc.trim().toUpperCase();

      const created = await apiFetch<SupplierRecord>("/api/v1/suppliers", {
        method: "POST",
        json: {
          ...(regSupplierCode.trim() ? { supplierCode: regSupplierCode.trim() } : {}),
          legalName: regLegalName.trim(),
          tradeName: regTradeName.trim() || null,
          gstin: regGstin.trim() || null,
          pan: regPan.trim() || null,
          email: regEmail.trim(),
          phone: regPhone.trim() || null,
          categories,
          addresses,
          bankDetails,
          paymentTermsDays: Number(regPaymentTerms) || 30,
        },
      });

      setRegisterOpen(false);
      resetRegisterForm();
      setBanner(
        `Supplier ${created.legalName} (${created.supplierCode}) registered in PENDING status.`
      );
      await loadSuppliers();
    } catch (err) {
      setRegisterError(
        err instanceof ApiClientError ? err.message : "Failed to register supplier."
      );
    } finally {
      setRegisterSaving(false);
    }
  }

  async function handleVerifyTransition(targetStatus: "VERIFIED" | "REJECTED" | "SUSPENDED") {
    if (!selectedSupplier) return;
    setVerifyingAction(targetStatus);
    setDetailError(null);
    try {
      const updated = await apiFetch<SupplierRecord>(
        `/api/v1/suppliers/${selectedSupplier.id}/verify`,
        {
          method: "POST",
          json: {
            status: targetStatus,
            ...(verifyNotes.trim() ? { reason: verifyNotes.trim() } : {}),
          },
        }
      );
      setSelectedSupplier((prev) => (prev ? { ...prev, ...updated } : updated));
      setVerifyNotes("");
      setBanner(
        `Supplier ${updated.supplierCode} verification status updated to ${updated.verificationStatus}.`
      );
      await loadSuppliers();
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to update verification status."
      );
    } finally {
      setVerifyingAction(null);
    }
  }

  async function handleAttachDocument(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSupplier) return;

    const resolvedName = docFile?.name || docFileName.trim();
    if (!resolvedName) {
      setDetailError("Select a file or provide a document file name.");
      return;
    }

    setDocUploading(true);
    setDetailError(null);
    try {
      let createdDoc: SupplierDocumentRecord;
      if (docFile) {
        const formData = new FormData();
        formData.append("file", docFile);
        formData.append("documentType", docType);
        if (docExpiry) formData.append("expiryDate", docExpiry);

        createdDoc = await apiFetch<SupplierDocumentRecord>(
          `/api/v1/suppliers/${selectedSupplier.id}/documents`,
          {
            method: "POST",
            body: formData,
          }
        );
      } else {
        createdDoc = await apiFetch<SupplierDocumentRecord>(
          `/api/v1/suppliers/${selectedSupplier.id}/documents`,
          {
            method: "POST",
            json: {
              documentType: docType,
              fileName: resolvedName,
              mimeType: "application/pdf",
              fileSizeBytes: 2048,
              ...(docExpiry ? { expiryDate: docExpiry } : {}),
            },
          }
        );
      }

      setDocuments((prev) => [createdDoc, ...prev]);
      setDocFile(null);
      setDocFileName("");
      setDocExpiry("");
      setBanner(`Compliance document '${createdDoc.fileName}' attached.`);
    } catch (err) {
      setDetailError(
        err instanceof ApiClientError ? err.message : "Failed to upload compliance document."
      );
    } finally {
      setDocUploading(false);
    }
  }

  function openEditModal(supplier: SupplierRecord) {
    const primaryAddr = supplier.addresses?.[0] ?? {};
    setEditTradeName(supplier.tradeName ?? "");
    setEditEmail(supplier.email);
    setEditPhone(supplier.phone ?? "");
    setEditCity(primaryAddr.city ?? "");
    setEditState(primaryAddr.state ?? "");
    setEditPin(primaryAddr.pin ?? "");
    setEditPaymentTerms(String(supplier.paymentTermsDays ?? 30));
    setEditError(null);
    setEditOpen(true);
  }

  async function handleEditSave(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedSupplier) return;
    setEditSaving(true);
    setEditError(null);
    try {
      const nextAddresses: SupplierAddress[] = [
        {
          ...(selectedSupplier.addresses?.[0] ?? { type: "HEAD_OFFICE" }),
          city: editCity.trim(),
          state: editState.trim(),
          pin: editPin.trim(),
        },
      ];

      const payload: Record<string, unknown> = {
        tradeName: editTradeName.trim() || null,
        email: editEmail.trim(),
        phone: editPhone.trim() || null,
        addresses: nextAddresses,
      };
      if (!isSupplier && canManage) {
        payload.paymentTermsDays = Number(editPaymentTerms) || 30;
      }

      const updated = await apiFetch<SupplierRecord>(
        `/api/v1/suppliers/${selectedSupplier.id}`,
        {
          method: "PATCH",
          json: payload,
        }
      );

      setSelectedSupplier((prev) => (prev ? { ...prev, ...updated } : updated));
      setEditOpen(false);
      setBanner(`Updated profile for ${updated.legalName}.`);
      await loadSuppliers();
    } catch (err) {
      setEditError(
        err instanceof ApiClientError ? err.message : "Unable to update supplier profile."
      );
    } finally {
      setEditSaving(false);
    }
  }

  if (isSupplier) {
    return (
      <ErrorState
        title="Internal supplier directory restricted"
        message="External supplier accounts cannot browse the company vendor directory. Use the Supplier Portal to manage your own profile, RFQs, quotations, and orders."
        action={
          <Link href="/supplier-portal">
            <Button variant="primary" size="sm">
              Go to Supplier Portal
            </Button>
          </Link>
        }
      />
    );
  }

  if (!canRead) {
    return (
      <ErrorState
        title="Supplier directory access restricted"
        message="Your assigned role does not have permission to view supplier records."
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

  const verifiedCount = suppliersList.filter((s) => s.verificationStatus === "VERIFIED").length;
  const pendingCount = suppliersList.filter((s) => s.verificationStatus === "PENDING").length;
  const avgScore =
    suppliersList.length > 0
      ? suppliersList.reduce((acc, s) => acc + toNum(s.performanceScore), 0) /
        suppliersList.length
      : 0;

  const columns: DataTableColumn<SupplierRecord>[] = [
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => (
        <div className="max-w-[230px] space-y-0.5">
          <div className="flex items-center gap-2">
            <span className="shrink-0 whitespace-nowrap font-mono text-xs font-semibold text-[var(--primary)]">
              {row.supplierCode}
            </span>
            <span className="truncate font-medium text-[var(--text)]">{row.legalName}</span>
          </div>
          <p className="truncate text-xs text-[var(--text-muted)]">
            {row.tradeName ? `${row.tradeName} · ` : ""}
            {row.email}
          </p>
        </div>
      ),
    },
    {
      key: "tax",
      header: "GSTIN / PAN",
      render: (row) => (
        <div className="font-mono text-xs space-y-0.5">
          <p className="text-[var(--text)]">{row.gstin || "—"}</p>
          <p className="text-[var(--text-subtle)]">{row.pan || "—"}</p>
        </div>
      ),
    },
    {
      key: "categories",
      header: "Categories",
      render: (row) => (
        <div className="flex flex-wrap gap-1">
          {row.categories && row.categories.length > 0 ? (
            row.categories.map((cat) => (
              <Badge key={cat} variant="neutral">
                {cat}
              </Badge>
            ))
          ) : (
            <span className="text-xs text-[var(--text-subtle)]">General</span>
          )}
        </div>
      ),
    },
    {
      key: "terms",
      header: "Terms",
      render: (row) => (
        <span className="whitespace-nowrap text-xs font-medium tabular-nums text-[var(--text)]">
          Net {row.paymentTermsDays}d
        </span>
      ),
    },
    {
      key: "performance",
      header: "Performance",
      render: (row) => (
        <div className="space-y-0.5 text-xs tabular-nums">
          <p className="font-semibold text-[var(--text)]">
            Score: {toNum(row.performanceScore).toFixed(1)}%
          </p>
          <p className="text-[11px] text-[var(--text-muted)]">
            OTD {toNum(row.onTimeDeliveryRate).toFixed(0)}% · QA{" "}
            {toNum(row.qualityRating).toFixed(0)}%
          </p>
        </div>
      ),
    },
    {
      key: "status",
      header: "Verification",
      render: (row) => <StatusBadge status={row.verificationStatus} />,
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (row) => (
        <div className="flex items-center justify-end gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              void openSupplierDetail(row);
            }}
          >
            {canVerify ? "Review & Docs" : "Profile & Docs"}
          </Button>
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Supplier &amp; Vendor Directory
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Manage vendor onboarding, GSTIN/PAN compliance KYC, verification status, and performance metrics.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadSuppliers()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
          {canManage ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                resetRegisterForm();
                setRegisterOpen(true);
              }}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              Register Supplier
            </Button>
          ) : null}
        </div>
      </div>

      {banner ? (
        <SuccessBanner message={banner} onDismiss={() => setBanner(null)} />
      ) : null}

      {/* Summary KPI Cards */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Total Suppliers</p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">{total}</p>
            </div>
            <div className="rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
              <Building2 className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Verified Vendors</p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                {verifiedCount}
              </p>
            </div>
            <div className="rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
              <ShieldCheck className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Pending Review</p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                {pendingCount}
              </p>
            </div>
            <div className="rounded-lg bg-[var(--warning-soft)] p-2 text-[var(--warning)]">
              <ShieldAlert className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardContent className="flex items-start justify-between pt-4">
            <div className="space-y-1">
              <p className="text-xs font-medium text-[var(--text-muted)]">Avg Performance</p>
              <p className="text-2xl font-bold tabular-nums text-[var(--text)]">
                {avgScore.toFixed(1)}%
              </p>
            </div>
            <div className="rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
              <Award className="h-4 w-4" />
            </div>
          </CardContent>
        </Card>
      </div>

      {/* Suppliers DataTable */}
      <DataTable
        columns={columns}
        data={suppliersList}
        keyExtractor={(row) => row.id}
        loading={loading}
        error={error}
        onRetry={() => void loadSuppliers()}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by supplier name, code, GSTIN, PAN, or email..."
        filterSlot={
          !isSupplier ? (
            <Select
              aria-label="Filter by verification status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              options={[
                { label: "All Verification Statuses", value: "" },
                ...SUPPLIER_VERIFICATION_STATUSES.map((s) => ({ label: s, value: s })),
              ]}
            />
          ) : null
        }
        onRowClick={(row) => void openSupplierDetail(row)}
        emptyTitle="No suppliers found"
        emptyDescription="Register a new supplier or adjust your search and verification filters."
        emptyAction={
          canManage ? (
            <Button
              variant="primary"
              size="sm"
              onClick={() => {
                resetRegisterForm();
                setRegisterOpen(true);
              }}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              Register Supplier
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

      {/* Register Supplier Modal */}
      <Modal
        open={registerOpen}
        onClose={() => setRegisterOpen(false)}
        title="Register New Supplier"
        description="Onboard a vendor with GSTIN, PAN, product categories, address, and bank details. Status starts as PENDING."
        size="lg"
      >
        <form id="register-supplier-form" onSubmit={handleRegisterSubmit} className="space-y-4">
          {registerError ? <ErrorState message={registerError} /> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Legal Name" required>
              <Input
                required
                value={regLegalName}
                onChange={(e) => setRegLegalName(e.target.value)}
                placeholder="e.g. Bharat Precision Alloys Pvt Ltd"
              />
            </FormField>
            <FormField label="Trade Name">
              <Input
                value={regTradeName}
                onChange={(e) => setRegTradeName(e.target.value)}
                placeholder="e.g. Bharat Alloys"
              />
            </FormField>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="Supplier Code" hint="Optional (auto-generated if blank)">
              <Input
                value={regSupplierCode}
                onChange={(e) => setRegSupplierCode(e.target.value)}
                placeholder="SUP-0003"
              />
            </FormField>
            <FormField label="GSTIN" hint="15-char GSTIN">
              <Input
                value={regGstin}
                onChange={(e) => setRegGstin(e.target.value)}
                placeholder="27AABCU9603R1ZM"
              />
            </FormField>
            <FormField label="PAN" hint="10-char PAN">
              <Input
                value={regPan}
                onChange={(e) => setRegPan(e.target.value)}
                placeholder="AABCU9603R"
              />
            </FormField>
          </div>

          <div className="grid gap-4 sm:grid-cols-3">
            <FormField label="Primary Email" required>
              <Input
                type="email"
                required
                value={regEmail}
                onChange={(e) => setRegEmail(e.target.value)}
                placeholder="sales@vendor.com"
              />
            </FormField>
            <FormField label="Phone">
              <Input
                value={regPhone}
                onChange={(e) => setRegPhone(e.target.value)}
                placeholder="+91-9820012345"
              />
            </FormField>
            <FormField label="Payment Terms (Days)">
              <Input
                type="number"
                min={0}
                max={365}
                value={regPaymentTerms}
                onChange={(e) => setRegPaymentTerms(e.target.value)}
              />
            </FormField>
          </div>

          <FormField
            label="Supply Categories"
            hint="Comma-separated category codes (e.g. RAW-MAT, IT-HW)"
          >
            <Input
              value={regCategoriesText}
              onChange={(e) => setRegCategoriesText(e.target.value)}
              placeholder="RAW-MAT, IT-HW"
            />
            {categoriesList.length > 0 ? (
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {categoriesList.map((cat) => (
                  <button
                    key={cat.id}
                    type="button"
                    onClick={() => {
                      const existing = regCategoriesText
                        .split(",")
                        .map((s) => s.trim())
                        .filter(Boolean);
                      if (!existing.includes(cat.code)) {
                        setRegCategoriesText([...existing, cat.code].join(", "));
                      }
                    }}
                    className="rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)] hover:border-[var(--primary)] hover:text-[var(--primary)]"
                  >
                    + {cat.code} ({cat.name})
                  </button>
                ))}
              </div>
            ) : null}
          </FormField>

          <div className="rounded-lg border border-[var(--border)] p-3 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Registered Office Address
            </p>
            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Address Line">
                <Input
                  value={regAddressLine1}
                  onChange={(e) => setRegAddressLine1(e.target.value)}
                  placeholder="Plot 42, MIDC Industrial Area"
                />
              </FormField>
              <FormField label="City">
                <Input
                  value={regCity}
                  onChange={(e) => setRegCity(e.target.value)}
                  placeholder="Pune"
                />
              </FormField>
              <FormField label="State">
                <Input
                  value={regState}
                  onChange={(e) => setRegState(e.target.value)}
                  placeholder="Maharashtra"
                />
              </FormField>
              <FormField label="PIN Code">
                <Input
                  value={regPin}
                  onChange={(e) => setRegPin(e.target.value)}
                  placeholder="411019"
                />
              </FormField>
            </div>
          </div>

          <div className="rounded-lg border border-[var(--border)] p-3 space-y-3">
            <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
              Bank Remittance Details
            </p>
            <div className="grid gap-3 sm:grid-cols-3">
              <FormField label="Bank Name">
                <Input
                  value={regBankName}
                  onChange={(e) => setRegBankName(e.target.value)}
                  placeholder="HDFC Bank"
                />
              </FormField>
              <FormField label="Account Number">
                <Input
                  value={regBankAccount}
                  onChange={(e) => setRegBankAccount(e.target.value)}
                  placeholder="50200012345678"
                />
              </FormField>
              <FormField label="IFSC Code">
                <Input
                  value={regBankIfsc}
                  onChange={(e) => setRegBankIfsc(e.target.value)}
                  placeholder="HDFC0000123"
                />
              </FormField>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setRegisterOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={registerSaving}>
              Register Supplier
            </Button>
          </div>
        </form>
      </Modal>

      {/* Supplier Detail, Verification & Compliance Documents Modal */}
      <Modal
        open={Boolean(selectedSupplier)}
        onClose={() => setSelectedSupplier(null)}
        title={
          selectedSupplier
            ? `${selectedSupplier.legalName} (${selectedSupplier.supplierCode})`
            : "Supplier Profile"
        }
        description="Compliance KYC documents, verification governance, and performance scorecard."
        size="xl"
      >
        {selectedSupplier ? (
          <div className="space-y-6">
            {detailError ? <ErrorState message={detailError} /> : null}

            {/* Top Overview + Performance */}
            <div className="grid gap-4 md:grid-cols-3">
              <div className="md:col-span-2 rounded-xl border border-[var(--border)] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <StatusBadge status={selectedSupplier.verificationStatus} />
                    <span className="text-xs text-[var(--text-muted)]">
                      Net {selectedSupplier.paymentTermsDays} days
                    </span>
                  </div>
                  {(canManage || (isSupplier && user.supplierId === selectedSupplier.id)) ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => openEditModal(selectedSupplier)}
                    >
                      Edit Contact / Address
                    </Button>
                  ) : null}
                </div>

                <div className="grid gap-3 text-xs sm:grid-cols-2">
                  <div>
                    <p className="text-[var(--text-subtle)]">Email &amp; Phone</p>
                    <p className="font-medium text-[var(--text)]">{selectedSupplier.email}</p>
                    <p className="text-[var(--text-muted)]">{selectedSupplier.phone || "—"}</p>
                  </div>
                  <div>
                    <p className="text-[var(--text-subtle)]">Tax Identifiers</p>
                    <p className="font-mono text-[var(--text)]">
                      GSTIN: {selectedSupplier.gstin || "Not provided"}
                    </p>
                    <p className="font-mono text-[var(--text-muted)]">
                      PAN: {selectedSupplier.pan || "Not provided"}
                    </p>
                  </div>
                  <div>
                    <p className="text-[var(--text-subtle)]">Primary Address</p>
                    {selectedSupplier.addresses?.[0] ? (
                      <p className="text-[var(--text)]">
                        {[
                          selectedSupplier.addresses[0].line1,
                          selectedSupplier.addresses[0].city,
                          selectedSupplier.addresses[0].state,
                          selectedSupplier.addresses[0].pin,
                        ]
                          .filter(Boolean)
                          .join(", ")}
                      </p>
                    ) : (
                      <p className="text-[var(--text-muted)]">No address recorded</p>
                    )}
                  </div>
                  <div>
                    <p className="text-[var(--text-subtle)]">Categories</p>
                    <div className="mt-1 flex flex-wrap gap-1">
                      {selectedSupplier.categories?.length ? (
                        selectedSupplier.categories.map((cat) => (
                          <Badge key={cat} variant="info">
                            {cat}
                          </Badge>
                        ))
                      ) : (
                        <span className="text-[var(--text-muted)]">Uncategorized</span>
                      )}
                    </div>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-[var(--border)] bg-[var(--surface-muted)]/40 p-4 space-y-3">
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Performance Metrics
                </p>
                {[
                  {
                    label: "Composite Score",
                    value: toNum(selectedSupplier.performanceScore),
                  },
                  {
                    label: "On-Time Delivery",
                    value: toNum(selectedSupplier.onTimeDeliveryRate),
                  },
                  {
                    label: "Quality Rating",
                    value: toNum(selectedSupplier.qualityRating),
                  },
                ].map((metric) => (
                  <div key={metric.label} className="space-y-1">
                    <div className="flex justify-between text-xs">
                      <span className="text-[var(--text-muted)]">{metric.label}</span>
                      <span className="font-semibold tabular-nums text-[var(--text)]">
                        {metric.value.toFixed(1)}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--border)]">
                      <div
                        className="h-full rounded-full bg-[var(--primary)]"
                        style={{ width: `${Math.min(100, Math.max(0, metric.value))}%` }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Verification Workflow (suppliers:verify) */}
            {canVerify ? (
              <div className="rounded-xl border border-[var(--border)] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-semibold text-[var(--text)]">
                      KYC &amp; Verification Workflow
                    </h3>
                    <p className="text-xs text-[var(--text-muted)]">
                      Only VERIFIED suppliers can be invited to RFQs. All status transitions are recorded in the audit ledger.
                    </p>
                  </div>
                  <StatusBadge status={selectedSupplier.verificationStatus} />
                </div>

                <FormField label="Verification Remarks / Reason (Optional)">
                  <Textarea
                    rows={2}
                    value={verifyNotes}
                    onChange={(e) => setVerifyNotes(e.target.value)}
                    placeholder="e.g. GSTIN & bank proof verified against NSDL portal."
                    className="min-h-[60px]"
                  />
                </FormField>

                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={selectedSupplier.verificationStatus === "VERIFIED"}
                    loading={verifyingAction === "VERIFIED"}
                    onClick={() => void handleVerifyTransition("VERIFIED")}
                    leftIcon={<CheckCircle2 className="h-4 w-4" />}
                  >
                    Approve &amp; Verify
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={selectedSupplier.verificationStatus === "SUSPENDED"}
                    loading={verifyingAction === "SUSPENDED"}
                    onClick={() => void handleVerifyTransition("SUSPENDED")}
                    leftIcon={<ShieldAlert className="h-4 w-4" />}
                  >
                    Suspend Vendor
                  </Button>
                  <Button
                    variant="danger"
                    size="sm"
                    disabled={selectedSupplier.verificationStatus === "REJECTED"}
                    loading={verifyingAction === "REJECTED"}
                    onClick={() => void handleVerifyTransition("REJECTED")}
                    leftIcon={<XCircle className="h-4 w-4" />}
                  >
                    Reject Onboarding
                  </Button>
                </div>
              </div>
            ) : null}

            {/* Compliance Documents */}
            <div className="rounded-xl border border-[var(--border)] p-4 space-y-4">
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-sm font-semibold text-[var(--text)]">
                    Compliance Documents
                  </h3>
                  <p className="text-xs text-[var(--text-muted)]">
                    SHA-256 verified KYC records linked to {selectedSupplier.supplierCode}.
                  </p>
                </div>
                <Badge variant="neutral">{documents.length} file(s)</Badge>
              </div>

              {detailLoading ? (
                <LoadingState compact message="Loading compliance documents..." />
              ) : documents.length === 0 ? (
                <EmptyState
                  icon={<FileCheck className="h-5 w-5" />}
                  title="No compliance documents attached"
                  description="Attach GSTIN certificate, PAN card, or ISO certifications below."
                />
              ) : (
                <div className="divide-y divide-[var(--border)] rounded-lg border border-[var(--border)]">
                  {documents.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex flex-col gap-2 px-3 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="info">{doc.documentType}</Badge>
                          <span className="font-medium text-[var(--text)]">{doc.fileName}</span>
                          <span className="text-[var(--text-subtle)]">
                            ({formatBytes(doc.fileSizeBytes)})
                          </span>
                        </div>
                        <p className="font-mono text-[11px] text-[var(--text-subtle)]">
                          SHA-256: {doc.sha256Checksum.slice(0, 16)}… · Uploaded{" "}
                          {formatDateTime(doc.createdAt)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        {doc.expiryDate ? (
                          <span className="text-[11px] text-[var(--text-muted)]">
                            Exp: {formatDate(doc.expiryDate)}
                          </span>
                        ) : null}
                        <StatusBadge status={doc.verifiedAt ? "VERIFIED" : "PENDING"} />
                      </div>
                    </div>
                  ))}
                </div>
              )}

              {(canManage || canVerify || (isSupplier && user.supplierId === selectedSupplier.id)) ? (
                <form
                  onSubmit={handleAttachDocument}
                  className="grid gap-3 rounded-lg bg-[var(--surface-muted)]/50 p-3 sm:grid-cols-12 sm:items-end"
                >
                  <div className="sm:col-span-4">
                    <FormField label="Document Type">
                      <Select
                        value={docType}
                        onChange={(e) => setDocType(e.target.value)}
                        options={DOC_TYPE_OPTIONS}
                      />
                    </FormField>
                  </div>
                  <div className="sm:col-span-4">
                    <FormField label="Select File (or enter filename)">
                      <Input
                        type="file"
                        onChange={(e) => {
                          const f = e.target.files?.[0] ?? null;
                          setDocFile(f);
                          if (f) setDocFileName(f.name);
                        }}
                      />
                    </FormField>
                  </div>
                  <div className="sm:col-span-2">
                    <FormField label="Expiry Date">
                      <Input
                        type="date"
                        value={docExpiry}
                        onChange={(e) => setDocExpiry(e.target.value)}
                      />
                    </FormField>
                  </div>
                  <div className="sm:col-span-2">
                    <Button
                      type="submit"
                      variant="primary"
                      size="md"
                      loading={docUploading}
                      className="w-full"
                      leftIcon={<FileUp className="h-4 w-4" />}
                    >
                      Attach
                    </Button>
                  </div>
                </form>
              ) : null}
            </div>
          </div>
        ) : null}
      </Modal>

      {/* Edit Supplier Contact / Address Modal */}
      <Modal
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title="Update Supplier Profile"
        description={
          isSupplier
            ? "Update your contact and registered address information."
            : "Update vendor contact, address, and payment terms."
        }
        size="md"
      >
        <form onSubmit={handleEditSave} className="space-y-4">
          {editError ? <ErrorState message={editError} /> : null}
          <FormField label="Trade Name">
            <Input
              value={editTradeName}
              onChange={(e) => setEditTradeName(e.target.value)}
            />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField label="Email" required>
              <Input
                type="email"
                required
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
              />
            </FormField>
            <FormField label="Phone">
              <Input value={editPhone} onChange={(e) => setEditPhone(e.target.value)} />
            </FormField>
          </div>
          <div className="grid gap-3 sm:grid-cols-3">
            <FormField label="City">
              <Input value={editCity} onChange={(e) => setEditCity(e.target.value)} />
            </FormField>
            <FormField label="State">
              <Input value={editState} onChange={(e) => setEditState(e.target.value)} />
            </FormField>
            <FormField label="PIN">
              <Input value={editPin} onChange={(e) => setEditPin(e.target.value)} />
            </FormField>
          </div>
          {!isSupplier && canManage ? (
            <FormField label="Payment Terms (Days)">
              <Input
                type="number"
                min={0}
                max={365}
                value={editPaymentTerms}
                onChange={(e) => setEditPaymentTerms(e.target.value)}
              />
            </FormField>
          ) : null}
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setEditOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" loading={editSaving}>
              Save Changes
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
