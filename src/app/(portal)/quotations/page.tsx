"use client";

import * as React from "react";
import Link from "next/link";
import {
  Award,
  CheckCircle2,
  ExternalLink,
  RefreshCw,
  Scale,
  ShieldCheck,
  TrendingDown,
  Trophy,
} from "lucide-react";
import { apiFetch, ApiClientError, extractCollection } from "@/lib/api-client";
import { hasPermission } from "@/lib/contracts/rbac";
import { formatCurrency, formatDate } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, Input, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { EmptyState, ErrorState, LoadingState, SuccessBanner } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

interface RfqSummary {
  id: string;
  rfqNumber: string;
  title: string;
  status: string;
  prNumber?: string;
  submissionDeadline?: string;
  awardedQuotationId?: string | null;
}

interface QuotationListRow {
  id: string;
  quoteNumber: string;
  rfqId: string;
  rfqNumber: string;
  rfqTitle: string;
  rfqStatus: string;
  prNumber?: string;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  supplierPerformanceScore?: string;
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
  comparisonScore: string | null;
  submittedAt: string;
}

interface ComparisonQuoteItem {
  id: string;
  requisitionItemId: string;
  productId: string;
  productSku: string;
  productName: string;
  unitOfMeasure: string;
  quantity: string;
  unitPrice: string;
  taxRate: string;
  taxAmount: string;
  lineTotal: string;
}

interface ComparisonQuotation {
  id: string;
  quoteNumber: string;
  rfqId: string;
  supplierId: string;
  status: string;
  currency: string;
  supplier: {
    id: string;
    supplierCode: string;
    legalName: string;
    tradeName: string | null;
    gstin: string | null;
    verificationStatus: string;
    performanceScore: string;
    onTimeDeliveryRate: string;
    qualityRating: string;
    paymentTermsDays: number;
  };
  subtotalAmount: string;
  taxAmount: string;
  freightAmount: string;
  additionalCharges: string;
  totalLandedCost: string;
  deliveryLeadDays: number;
  paymentTerms: string;
  warrantyMonths: number;
  validUntil: string;
  notes: string | null;
  submittedAt: string;
  comparisonScore: string;
  rank: number;
  rankByLandedCost: number;
  isLowestLandedCost: boolean;
  isHighestOverallScore: boolean;
  scoreBreakdown: {
    landedCostScore: string;
    deliveryLeadTimeScore: string;
    supplierPerformanceScore: string;
    warrantyAndTermsScore: string;
    weights: {
      landedCost: number;
      deliveryLeadTime: number;
      supplierPerformance: number;
      warrantyAndTerms: number;
    };
  };
  items: ComparisonQuoteItem[];
}

interface ComparisonRequisitionItem {
  id: string;
  lineNumber: number;
  productId: string;
  productSku: string;
  productName: string;
  unitOfMeasure: string;
  quantity: string;
  unit: string;
  estimatedUnitPrice: string;
}

interface ComparisonPayload {
  rfq: {
    id: string;
    rfqNumber: string;
    title: string;
    status: string;
    requisitionId: string;
    prNumber: string;
    submissionDeadline: string;
    awardedQuotationId: string | null;
  };
  requisitionItems: ComparisonRequisitionItem[];
  quotations: ComparisonQuotation[];
  recommendedLowestLandedCost: {
    quotationId: string;
    quoteNumber: string;
    supplierId: string;
    supplierName: string;
    totalLandedCost: string;
    comparisonScore: string;
    deliveryLeadDays: number;
  } | null;
  recommendedHighestOverall: {
    quotationId: string;
    quoteNumber: string;
    supplierId: string;
    supplierName: string;
    totalLandedCost: string;
    comparisonScore: string;
    deliveryLeadDays: number;
  } | null;
}

function num(val: string | number | null | undefined): number {
  const n = typeof val === "string" ? Number(val) : Number(val ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export default function QuotationsComparisonPage() {
  const { user } = useSession();
  const canReadQuotations = hasPermission(user.role, "quotations:read");
  const canAward = hasPermission(user.role, "quotations:award");
  const isSupplier = user.role === "SUPPLIER";

  const [rfqsList, setRfqsList] = React.useState<RfqSummary[]>([]);
  const [selectedRfqId, setSelectedRfqId] = React.useState("");
  const [comparison, setComparison] = React.useState<ComparisonPayload | null>(null);
  const [allQuotes, setAllQuotes] = React.useState<QuotationListRow[]>([]);

  const [loadingInit, setLoadingInit] = React.useState(true);
  const [loadingComparison, setLoadingComparison] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<{ message: string; poNumber?: string } | null>(null);

  // Award Modal state
  const [awardTarget, setAwardTarget] = React.useState<ComparisonQuotation | null>(null);
  const [awardPoStatus, setAwardPoStatus] = React.useState<"PENDING_APPROVAL" | "DRAFT">(
    "PENDING_APPROVAL"
  );
  const [awardDeliveryDate, setAwardDeliveryDate] = React.useState("");
  const [awardPaymentTerms, setAwardPaymentTerms] = React.useState("");
  const [awardDeliveryTerms, setAwardDeliveryTerms] = React.useState("");
  const [awardNotes, setAwardNotes] = React.useState("");
  const [awardSaving, setAwardSaving] = React.useState(false);
  const [awardError, setAwardError] = React.useState<string | null>(null);

  const preloadedRfqRef = React.useRef<string | null>(null);

  const loadInitialData = React.useCallback(async () => {
    if (!canReadQuotations) {
      setLoadingInit(false);
      return;
    }
    setLoadingInit(true);
    setError(null);

    try {
      const urlRfqId =
        typeof window !== "undefined"
          ? new URLSearchParams(window.location.search).get("rfqId")
          : null;

      if (isSupplier) {
        const res = await apiFetch<unknown>("/api/v1/quotations?pageSize=50");
        const quotes = extractCollection<QuotationListRow>(res, ["quotations", "items"]);
        setAllQuotes(quotes);
        return;
      }

      const [rfqsRes, quotesRes, directComp] = await Promise.all([
        apiFetch<unknown>("/api/v1/rfqs?pageSize=100").catch(() => []),
        apiFetch<unknown>("/api/v1/quotations?pageSize=50").catch(() => []),
        urlRfqId
          ? apiFetch<ComparisonPayload>(`/api/v1/rfqs/${urlRfqId}/comparison`).catch(() => null)
          : Promise.resolve(null),
      ]);

      const rfqs = extractCollection<RfqSummary>(rfqsRes, ["rfqs", "items", "records"]);
      const quotes = extractCollection<QuotationListRow>(quotesRes, ["quotations", "items"]);

      setAllQuotes(quotes);

      // If /api/v1/rfqs returned empty (or wasn't populated), derive RFQ choices from quotations
      let resolvedRfqs = rfqs;
      if (resolvedRfqs.length === 0 && quotes.length > 0) {
        const seen = new Map<string, RfqSummary>();
        for (const q of quotes) {
          if (!seen.has(q.rfqId)) {
            seen.set(q.rfqId, {
              id: q.rfqId,
              rfqNumber: q.rfqNumber,
              title: q.rfqTitle,
              status: q.rfqStatus,
              prNumber: q.prNumber,
            });
          }
        }
        resolvedRfqs = Array.from(seen.values());
      }

      setRfqsList(resolvedRfqs);

      const rfqWithQuote = resolvedRfqs.find((r) => quotes.some((q) => q.rfqId === r.id));
      const targetRfqId =
        urlRfqId && resolvedRfqs.some((r) => r.id === urlRfqId)
          ? urlRfqId
          : rfqWithQuote?.id ?? resolvedRfqs[0]?.id ?? "";

      if (targetRfqId) {
        if (directComp && urlRfqId === targetRfqId) {
          preloadedRfqRef.current = targetRfqId;
          setComparison(directComp);
        } else {
          try {
            const compData = await apiFetch<ComparisonPayload>(
              `/api/v1/rfqs/${targetRfqId}/comparison`
            );
            preloadedRfqRef.current = targetRfqId;
            setComparison(compData);
          } catch {
            // Let useEffect retry/surface error cleanly if needed
          }
        }
      }
      setSelectedRfqId((prev) => {
        if (urlRfqId && resolvedRfqs.some((r) => r.id === urlRfqId)) return urlRfqId;
        if (prev && resolvedRfqs.some((r) => r.id === prev)) return prev;
        return targetRfqId;
      });
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load quotations and RFQs."
      );
    } finally {
      setLoadingInit(false);
    }
  }, [canReadQuotations, isSupplier]);

  const loadComparison = React.useCallback(
    async (rfqId: string) => {
      if (!rfqId || isSupplier) {
        setComparison(null);
        return;
      }
      setLoadingComparison(true);
      setError(null);
      try {
        const data = await apiFetch<ComparisonPayload>(
          `/api/v1/rfqs/${rfqId}/comparison`
        );
        setComparison(data);
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Unable to compute vendor comparison matrix."
        );
        setComparison(null);
      } finally {
        setLoadingComparison(false);
      }
    },
    [isSupplier]
  );

  React.useEffect(() => {
    void loadInitialData();
  }, [loadInitialData]);

  React.useEffect(() => {
    if (selectedRfqId && !isSupplier) {
      if (preloadedRfqRef.current === selectedRfqId) {
        preloadedRfqRef.current = null;
        return;
      }
      void loadComparison(selectedRfqId);
    }
  }, [selectedRfqId, isSupplier, loadComparison]);

  const openAwardModal = (quote: ComparisonQuotation) => {
    setAwardTarget(quote);
    setAwardPoStatus("PENDING_APPROVAL");
    setAwardPaymentTerms(quote.paymentTerms);
    setAwardDeliveryTerms("Standard Delivery at Designated Warehouse");
    const defaultDate = new Date(Date.now() + Math.max(0, quote.deliveryLeadDays) * 86_400_000)
      .toISOString()
      .slice(0, 10);
    setAwardDeliveryDate(defaultDate);
    setAwardNotes("");
    setAwardError(null);
  };

  const handleConfirmAward = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!awardTarget || !comparison) return;
    setAwardSaving(true);
    setAwardError(null);
    try {
      const result = await apiFetch<{
        purchaseOrder: { id: string; poNumber: string; status: string };
      }>(`/api/v1/rfqs/${comparison.rfq.id}/award`, {
        method: "POST",
        json: {
          quotationId: awardTarget.id,
          initialPoStatus: awardPoStatus,
          expectedDeliveryDate: awardDeliveryDate || undefined,
          paymentTerms: awardPaymentTerms.trim() || undefined,
          deliveryTerms: awardDeliveryTerms.trim() || undefined,
          notes: awardNotes.trim() || undefined,
        },
      });

      setBanner({
        message: `Awarded ${awardTarget.supplier.legalName} (${awardTarget.quoteNumber}). Purchase Order ${result.purchaseOrder.poNumber} generated (${result.purchaseOrder.status}).`,
        poNumber: result.purchaseOrder.poNumber,
      });
      setAwardTarget(null);
      await Promise.all([loadComparison(comparison.rfq.id), loadInitialData()]);
    } catch (err) {
      setAwardError(
        err instanceof ApiClientError
          ? err.message
          : "Failed to award quotation and generate Purchase Order."
      );
    } finally {
      setAwardSaving(false);
    }
  };

  if (!canReadQuotations) {
    return (
      <ErrorState
        title="Quotations access restricted"
        message="Your assigned role does not have permission to view supplier quotations."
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

  const quotesTableColumns: DataTableColumn<QuotationListRow>[] = [
    {
      key: "quoteNumber",
      header: "Quote #",
      render: (q) => (
        <div>
          <p className="font-mono text-xs font-semibold text-[var(--text)]">{q.quoteNumber}</p>
          <p className="text-[11px] text-[var(--text-muted)]">{formatDate(q.submittedAt)}</p>
        </div>
      ),
    },
    {
      key: "rfq",
      header: "RFQ",
      render: (q) => (
        <div>
          <p className="font-mono text-xs font-medium text-[var(--text)]">{q.rfqNumber}</p>
          <p className="max-w-[200px] truncate text-xs text-[var(--text-muted)]">{q.rfqTitle}</p>
        </div>
      ),
    },
    ...(isSupplier
      ? []
      : [
          {
            key: "supplier",
            header: "Supplier",
            render: (q: QuotationListRow) => (
              <div>
                <p className="text-xs font-medium text-[var(--text)]">{q.supplierName}</p>
                <p className="font-mono text-[11px] text-[var(--text-subtle)]">{q.supplierCode}</p>
              </div>
            ),
          },
        ]),
    {
      key: "landedCost",
      header: "Total Landed Cost",
      align: "right",
      render: (q) => (
        <span className="font-semibold tabular-nums text-[var(--text)]">
          {formatCurrency(q.totalLandedCost, q.currency)}
        </span>
      ),
    },
    {
      key: "leadDays",
      header: "Lead Time",
      align: "right",
      render: (q) => <span className="tabular-nums text-xs">{q.deliveryLeadDays} days</span>,
    },
    {
      key: "score",
      header: "Score",
      align: "right",
      render: (q) =>
        q.comparisonScore ? (
          <Badge variant="purple" className="tabular-nums">
            {num(q.comparisonScore).toFixed(1)} / 100
          </Badge>
        ) : (
          <span className="text-xs text-[var(--text-subtle)]">—</span>
        ),
    },
    {
      key: "status",
      header: "Status",
      render: (q) => <StatusBadge status={q.status} />,
    },
    ...(!isSupplier
      ? [
          {
            key: "action",
            header: "Compare",
            align: "right" as const,
            render: (q: QuotationListRow) => (
              <Button
                size="sm"
                variant={selectedRfqId === q.rfqId ? "secondary" : "outline"}
                onClick={() => setSelectedRfqId(q.rfqId)}
              >
                {selectedRfqId === q.rfqId ? "Viewing" : "Compare RFQ"}
              </Button>
            ),
          },
        ]
      : []),
  ];

  if (isSupplier) {
    return (
      <div className="space-y-6">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
              My Submitted Quotations
            </h1>
            <p className="text-sm text-[var(--text-muted)]">
              Track quotations submitted by your organization and award outcomes.
            </p>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={() => void loadInitialData()}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
        </div>

        <DataTable
          columns={quotesTableColumns}
          data={allQuotes}
          keyExtractor={(row) => row.id}
          loading={loadingInit}
          error={error}
          onRetry={() => void loadInitialData()}
          emptyTitle="No quotations submitted yet"
          emptyDescription="Respond to an invited RFQ in the Supplier Portal to submit your quotation."
          emptyAction={
            <Link href="/supplier-portal">
              <Button variant="primary" size="sm">
                Open Supplier Portal
              </Button>
            </Link>
          }
        />
      </div>
    );
  }

  const rfqCanBeAwarded =
    canAward &&
    comparison !== null &&
    (comparison.rfq.status === "PUBLISHED" || comparison.rfq.status === "EVALUATION");

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Vendor Quotation Comparison
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Deterministic landed-cost matrix, weighted multi-criteria scoring, and supplier award.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Link href="/rfqs">
            <Button variant="outline" size="sm">
              View RFQs
            </Button>
          </Link>
          <Link href="/purchase-orders">
            <Button variant="outline" size="sm" rightIcon={<ExternalLink className="h-3.5 w-3.5" />}>
              Purchase Orders
            </Button>
          </Link>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              void loadInitialData();
              if (selectedRfqId) void loadComparison(selectedRfqId);
            }}
            leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
          >
            Refresh
          </Button>
        </div>
      </div>

      {banner ? (
        <SuccessBanner
          message={banner.message}
          onDismiss={() => setBanner(null)}
        />
      ) : null}

      {error ? (
        <ErrorState
          message={error}
          onRetry={() => (selectedRfqId ? void loadComparison(selectedRfqId) : void loadInitialData())}
        />
      ) : null}

      {/* RFQ Selector Bar */}
      <Card>
        <CardContent className="flex flex-col gap-4 py-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="w-full sm:max-w-md">
            <FormField label="Select RFQ to Compare" htmlFor="rfq-selector">
              <Select
                id="rfq-selector"
                value={selectedRfqId}
                onChange={(e) => setSelectedRfqId(e.target.value)}
                placeholder={
                  loadingInit
                    ? "Loading RFQs..."
                    : rfqsList.length === 0
                      ? "No RFQs available"
                      : "Choose an RFQ..."
                }
                options={rfqsList.map((rfq) => ({
                  value: rfq.id,
                  label: `${rfq.rfqNumber} — ${rfq.title} (${rfq.status})`,
                }))}
              />
            </FormField>
          </div>
          {comparison ? (
            <div className="flex flex-wrap items-center gap-3 text-xs text-[var(--text-muted)]">
              <span>
                PR:{" "}
                <strong className="font-mono text-[var(--text)]">
                  {comparison.rfq.prNumber}
                </strong>
              </span>
              <span>
                Deadline:{" "}
                <strong className="text-[var(--text)]">
                  {formatDate(comparison.rfq.submissionDeadline)}
                </strong>
              </span>
              <StatusBadge status={comparison.rfq.status} />
            </div>
          ) : null}
        </CardContent>
      </Card>

      {/* Comparison Matrix Content */}
      {loadingInit || loadingComparison ? (
        <LoadingState message="Calculating deterministic landed costs & comparison scores..." />
      ) : !selectedRfqId || rfqsList.length === 0 ? (
        <EmptyState
          icon={<Scale className="h-5 w-5" />}
          title="No RFQs available for comparison"
          description="Publish an RFQ from an approved requisition and invite verified suppliers to collect quotations."
          action={
            <Link href="/rfqs">
              <Button variant="primary" size="sm">
                Go to RFQs
              </Button>
            </Link>
          }
        />
      ) : comparison && comparison.quotations.length === 0 ? (
        <EmptyState
          icon={<Scale className="h-5 w-5" />}
          title={`No submitted quotations for ${comparison.rfq.rfqNumber}`}
          description="Invited suppliers have not submitted quotations for this RFQ yet."
        />
      ) : comparison ? (
        <>
          {/* Recommendation Cards */}
          <div className="grid gap-4 md:grid-cols-3">
            <Card className="border-emerald-200 dark:border-emerald-900/60">
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
                  <TrendingDown className="h-4 w-4" />
                  Lowest Landed Cost
                </CardDescription>
                <CardTitle className="text-lg">
                  {comparison.recommendedLowestLandedCost?.supplierName ?? "—"}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-xs text-[var(--text-muted)]">
                <p className="text-base font-bold tabular-nums text-[var(--text)]">
                  {comparison.recommendedLowestLandedCost
                    ? formatCurrency(
                        comparison.recommendedLowestLandedCost.totalLandedCost,
                        comparison.quotations[0]?.currency ?? "INR"
                      )
                    : "—"}
                </p>
                <p>
                  Quote{" "}
                  <span className="font-mono">
                    {comparison.recommendedLowestLandedCost?.quoteNumber}
                  </span>{" "}
                  • {comparison.recommendedLowestLandedCost?.deliveryLeadDays}d lead time
                </p>
              </CardContent>
            </Card>

            <Card className="border-indigo-200 dark:border-indigo-900/60">
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center gap-1.5 font-medium text-indigo-700 dark:text-indigo-400">
                  <Trophy className="h-4 w-4" />
                  Recommended Overall Score
                </CardDescription>
                <CardTitle className="text-lg">
                  {comparison.recommendedHighestOverall?.supplierName ?? "—"}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-1 text-xs text-[var(--text-muted)]">
                <p className="text-base font-bold tabular-nums text-[var(--text)]">
                  {comparison.recommendedHighestOverall
                    ? `${num(comparison.recommendedHighestOverall.comparisonScore).toFixed(2)} / 100`
                    : "—"}
                </p>
                <p>
                  Landed Cost:{" "}
                  {comparison.recommendedHighestOverall
                    ? formatCurrency(
                        comparison.recommendedHighestOverall.totalLandedCost,
                        comparison.quotations[0]?.currency ?? "INR"
                      )
                    : "—"}
                </p>
              </CardContent>
            </Card>

            <Card>
              <CardHeader className="pb-2">
                <CardDescription className="flex items-center gap-1.5 font-medium">
                  <ShieldCheck className="h-4 w-4 text-[var(--primary)]" />
                  Deterministic Scoring Model
                </CardDescription>
                <CardTitle className="text-lg">
                  {comparison.quotations.length} Vendor{comparison.quotations.length === 1 ? "" : "s"} Evaluated
                </CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-x-3 gap-y-1 text-xs text-[var(--text-muted)]">
                <span>Landed Cost: <strong className="text-[var(--text)]">50%</strong></span>
                <span>Lead Time: <strong className="text-[var(--text)]">20%</strong></span>
                <span>Performance: <strong className="text-[var(--text)]">20%</strong></span>
                <span>Warranty & Terms: <strong className="text-[var(--text)]">10%</strong></span>
              </CardContent>
            </Card>
          </div>

          {/* Side-by-Side Comparison Matrix */}
          <Card className="overflow-hidden">
            <CardHeader>
              <CardTitle>Side-by-Side Vendor Comparison Matrix</CardTitle>
              <CardDescription>
                Columns are ranked highest-to-lowest by deterministic composite score.
              </CardDescription>
            </CardHeader>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60">
                    <th className="min-w-[220px] px-4 py-3 text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                      Evaluation Criteria
                    </th>
                    {comparison.quotations.map((q) => (
                      <th
                        key={q.id}
                        className="min-w-[220px] border-l border-[var(--border)] px-4 py-3 align-top"
                      >
                        <div className="space-y-1.5">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={q.rank === 1 ? "purple" : "neutral"}>
                              Rank #{q.rank}
                            </Badge>
                            {q.isHighestOverallScore ? (
                              <Badge variant="success">Recommended</Badge>
                            ) : null}
                            {q.isLowestLandedCost ? (
                              <Badge variant="info">Lowest Cost</Badge>
                            ) : null}
                            <StatusBadge status={q.status} />
                          </div>
                          <p className="text-sm font-semibold text-[var(--text)]">
                            {q.supplier.legalName}
                          </p>
                          <p className="font-mono text-xs text-[var(--text-muted)]">
                            {q.quoteNumber} • {q.supplier.supplierCode}
                          </p>
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)] text-xs sm:text-sm">
                  {/* Line Items Section */}
                  {comparison.requisitionItems.map((reqItem) => (
                    <tr key={reqItem.id} className="hover:bg-[var(--surface-muted)]/30">
                      <td className="px-4 py-3">
                        <p className="font-medium text-[var(--text)]">
                          {reqItem.productSku} — {reqItem.productName}
                        </p>
                        <p className="text-xs text-[var(--text-muted)]">
                          Qty: {num(reqItem.quantity)} {reqItem.unit} (Est.{" "}
                          {formatCurrency(reqItem.estimatedUnitPrice, comparison.quotations[0]?.currency ?? "INR")})
                        </p>
                      </td>
                      {comparison.quotations.map((q) => {
                        const match =
                          q.items.find((i) => i.requisitionItemId === reqItem.id) ??
                          q.items.find((i) => i.productId === reqItem.productId);
                        return (
                          <td
                            key={q.id}
                            className="border-l border-[var(--border)] px-4 py-3 tabular-nums"
                          >
                            {match ? (
                              <div>
                                <p className="font-medium text-[var(--text)]">
                                  {formatCurrency(match.unitPrice, q.currency)} / {match.unitOfMeasure}
                                </p>
                                <p className="text-xs text-[var(--text-muted)]">
                                  Tax {num(match.taxRate).toFixed(1)}% • Line{" "}
                                  {formatCurrency(match.lineTotal, q.currency)}
                                </p>
                              </div>
                            ) : (
                              <span className="text-[var(--text-subtle)]">—</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}

                  {/* Cost Breakdown */}
                  <tr>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-muted)]">
                      Subtotal (Excl. Tax)
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-2.5 tabular-nums">
                        {formatCurrency(q.subtotalAmount, q.currency)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-muted)]">
                      GST / Tax Amount
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-2.5 tabular-nums">
                        {formatCurrency(q.taxAmount, q.currency)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-muted)]">
                      Freight Charges
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-2.5 tabular-nums">
                        {formatCurrency(q.freightAmount, q.currency)}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-muted)]">
                      Additional Charges
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-2.5 tabular-nums">
                        {formatCurrency(q.additionalCharges, q.currency)}
                      </td>
                    ))}
                  </tr>
                  <tr className="bg-[var(--surface-muted)]/50">
                    <td className="px-4 py-3 font-bold text-[var(--text)]">
                      Total Landed Cost
                    </td>
                    {comparison.quotations.map((q) => (
                      <td
                        key={q.id}
                        className="border-l border-[var(--border)] px-4 py-3 font-bold tabular-nums text-[var(--text)]"
                      >
                        <span className={q.isLowestLandedCost ? "text-emerald-600 dark:text-emerald-400" : ""}>
                          {formatCurrency(q.totalLandedCost, q.currency)}
                        </span>
                      </td>
                    ))}
                  </tr>

                  {/* Commercial & Delivery Terms */}
                  <tr>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-muted)]">
                      Delivery Lead Time
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-2.5 tabular-nums">
                        {q.deliveryLeadDays} days
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-muted)]">
                      Payment Terms
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-2.5">
                        {q.paymentTerms}
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-muted)]">
                      Warranty Coverage
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-2.5 tabular-nums">
                        {q.warrantyMonths} months
                      </td>
                    ))}
                  </tr>
                  <tr>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-muted)]">
                      Quote Valid Until
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-2.5 tabular-nums">
                        {formatDate(q.validUntil)}
                      </td>
                    ))}
                  </tr>

                  {/* Supplier Performance */}
                  <tr>
                    <td className="px-4 py-2.5 font-medium text-[var(--text-muted)]">
                      Historical Supplier Performance
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-2.5">
                        <div className="space-y-0.5 text-xs">
                          <p className="font-semibold text-[var(--text)] tabular-nums">
                            Score: {num(q.supplier.performanceScore).toFixed(1)} / 100
                          </p>
                          <p className="text-[var(--text-muted)] tabular-nums">
                            OTD: {num(q.supplier.onTimeDeliveryRate).toFixed(1)}% • Quality:{" "}
                            {num(q.supplier.qualityRating).toFixed(1)}%
                          </p>
                        </div>
                      </td>
                    ))}
                  </tr>

                  {/* Score Breakdown */}
                  <tr className="bg-[var(--surface-muted)]/30">
                    <td className="px-4 py-3 font-medium text-[var(--text-muted)]">
                      Weighted Sub-Scores
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-3">
                        <div className="grid grid-cols-2 gap-1 text-[11px] text-[var(--text-muted)] tabular-nums">
                          <span>Cost (50%): {num(q.scoreBreakdown.landedCostScore).toFixed(1)}</span>
                          <span>Lead (20%): {num(q.scoreBreakdown.deliveryLeadTimeScore).toFixed(1)}</span>
                          <span>Perf (20%): {num(q.scoreBreakdown.supplierPerformanceScore).toFixed(1)}</span>
                          <span>Terms (10%): {num(q.scoreBreakdown.warrantyAndTermsScore).toFixed(1)}</span>
                        </div>
                      </td>
                    ))}
                  </tr>

                  <tr className="bg-[var(--surface-muted)]/60">
                    <td className="px-4 py-3 font-bold text-[var(--text)]">
                      Composite Comparison Score
                    </td>
                    {comparison.quotations.map((q) => (
                      <td
                        key={q.id}
                        className="border-l border-[var(--border)] px-4 py-3 font-bold tabular-nums text-[var(--primary)]"
                      >
                        {num(q.comparisonScore).toFixed(2)} / 100
                      </td>
                    ))}
                  </tr>

                  {/* Award Action Row */}
                  <tr>
                    <td className="px-4 py-3 font-medium text-[var(--text-muted)]">
                      Award Decision
                    </td>
                    {comparison.quotations.map((q) => (
                      <td key={q.id} className="border-l border-[var(--border)] px-4 py-3">
                        {q.status === "AWARDED" ? (
                          <div className="inline-flex items-center gap-1.5 text-xs font-semibold text-emerald-600 dark:text-emerald-400">
                            <CheckCircle2 className="h-4 w-4" />
                            Awarded
                          </div>
                        ) : rfqCanBeAwarded &&
                          (q.status === "SUBMITTED" || q.status === "SHORTLISTED") ? (
                          <Button
                            size="sm"
                            variant={q.isHighestOverallScore ? "primary" : "outline"}
                            onClick={() => openAwardModal(q)}
                            leftIcon={<Award className="h-3.5 w-3.5" />}
                          >
                            Award Supplier & Generate PO
                          </Button>
                        ) : (
                          <StatusBadge status={q.status} />
                        )}
                      </td>
                    ))}
                  </tr>
                </tbody>
              </table>
            </div>
          </Card>
        </>
      ) : null}

      {/* All Quotations Directory */}
      <div className="space-y-3">
        <h2 className="text-base font-semibold text-[var(--text)]">
          All Submitted Quotations
        </h2>
        <DataTable
          columns={quotesTableColumns}
          data={allQuotes}
          keyExtractor={(row) => row.id}
          loading={loadingInit}
          emptyTitle="No quotations recorded"
          emptyDescription="Quotations submitted by invited vendors will appear here."
        />
      </div>

      {/* Award Confirmation Modal */}
      <Modal
        open={Boolean(awardTarget)}
        onClose={() => !awardSaving && setAwardTarget(null)}
        title="Award Supplier & Generate Purchase Order"
        description={
          awardTarget && comparison
            ? `Award ${comparison.rfq.rfqNumber} to ${awardTarget.supplier.legalName} (${awardTarget.quoteNumber}). Competing quotations will be marked REJECTED.`
            : undefined
        }
        size="md"
        footer={
          <>
            <Button
              variant="outline"
              onClick={() => setAwardTarget(null)}
              disabled={awardSaving}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              form="award-po-form"
              variant="primary"
              loading={awardSaving}
              leftIcon={<Award className="h-4 w-4" />}
            >
              Confirm Award & Generate PO
            </Button>
          </>
        }
      >
        {awardTarget ? (
          <form id="award-po-form" onSubmit={handleConfirmAward} className="space-y-4">
            {awardError ? <ErrorState title="Award failed" message={awardError} /> : null}

            <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 p-3 text-xs">
              <div className="flex items-center justify-between">
                <span className="text-[var(--text-muted)]">Selected Supplier</span>
                <strong className="text-[var(--text)]">{awardTarget.supplier.legalName}</strong>
              </div>
              <div className="mt-1 flex items-center justify-between">
                <span className="text-[var(--text-muted)]">Total Landed Cost</span>
                <strong className="tabular-nums text-[var(--text)]">
                  {formatCurrency(awardTarget.totalLandedCost, awardTarget.currency)}
                </strong>
              </div>
              <div className="mt-1 flex items-center justify-between">
                <span className="text-[var(--text-muted)]">Composite Score</span>
                <strong className="tabular-nums text-[var(--primary)]">
                  {num(awardTarget.comparisonScore).toFixed(2)} / 100
                </strong>
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <FormField label="Initial PO Status" htmlFor="award-po-status" required>
                <Select
                  id="award-po-status"
                  value={awardPoStatus}
                  onChange={(e) =>
                    setAwardPoStatus(e.target.value as "PENDING_APPROVAL" | "DRAFT")
                  }
                  options={[
                    { label: "Pending Approval", value: "PENDING_APPROVAL" },
                    { label: "Draft", value: "DRAFT" },
                  ]}
                />
              </FormField>

              <FormField label="Expected Delivery Date" htmlFor="award-delivery-date">
                <Input
                  id="award-delivery-date"
                  type="date"
                  value={awardDeliveryDate}
                  onChange={(e) => setAwardDeliveryDate(e.target.value)}
                />
              </FormField>
            </div>

            <FormField label="Payment Terms" htmlFor="award-payment-terms">
              <Input
                id="award-payment-terms"
                value={awardPaymentTerms}
                onChange={(e) => setAwardPaymentTerms(e.target.value)}
                placeholder="e.g. Net 30"
              />
            </FormField>

            <FormField label="Delivery Terms" htmlFor="award-delivery-terms">
              <Input
                id="award-delivery-terms"
                value={awardDeliveryTerms}
                onChange={(e) => setAwardDeliveryTerms(e.target.value)}
                placeholder="e.g. CIF Mumbai Central Warehouse"
              />
            </FormField>

            <FormField label="Award Justification / Notes" htmlFor="award-notes">
              <Textarea
                id="award-notes"
                value={awardNotes}
                onChange={(e) => setAwardNotes(e.target.value)}
                placeholder="Optional procurement award justification..."
              />
            </FormField>
          </form>
        ) : null}
      </Modal>
    </div>
  );
}
