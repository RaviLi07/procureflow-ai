"use client";

import * as React from "react";
import Link from "next/link";
import {
  CheckCircle2,
  Eye,
  PackageCheck,
  Plus,
  RefreshCw,
  Send,
} from "lucide-react";
import {
  apiFetch,
  apiFetchWithMeta,
  ApiClientError,
  extractCollection,
} from "@/lib/api-client";
import { GRN_STATUSES } from "@/lib/contracts/enums";
import { hasPermission } from "@/lib/contracts/rbac";
import { formatCurrency, formatDate, formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { Badge, StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormField, Input, Textarea } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState, SuccessBanner } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

interface GrnSummaryRow {
  id: string;
  grnNumber: string;
  purchaseOrderId: string;
  poNumber: string;
  poStatus: string;
  supplierId: string;
  supplierCode: string;
  supplierName: string;
  warehouseId: string;
  warehouseCode: string;
  warehouseName: string;
  receivedByName: string | null;
  deliveryChallanNumber: string | null;
  status: string;
  receivedAt: string;
  postedAt: string | null;
  createdAt: string;
  summary: {
    lineCount: number;
    totalReceived: string;
    totalAccepted: string;
    totalDamaged: string;
    totalRejected: string;
  };
}

interface GrnDetailItem {
  id: string;
  poItemId: string;
  lineNumber: number;
  productId: string;
  productSku: string;
  productName: string;
  unitOfMeasure: string;
  isBatchTracked: boolean;
  unit: string;
  unitPrice: string;
  quantityOrdered: string;
  poQuantityReceived: string;
  quantityReceived: string;
  quantityAccepted: string;
  quantityDamaged: string;
  quantityRejected: string;
  batchNumber: string | null;
  expiryDate: string | null;
  notes: string | null;
}

interface GrnLedgerEntry {
  id: string;
  productSku: string;
  productName: string;
  movementType: string;
  quantityDelta: string;
  unitCost: string;
  totalValueDelta: string;
  balanceAfter: string;
  batchNumber: string | null;
  createdAt: string;
}

interface GrnDetailPayload {
  id: string;
  grnNumber: string;
  purchaseOrderId: string;
  warehouseId: string;
  deliveryChallanNumber: string | null;
  status: string;
  notes: string | null;
  receivedAt: string;
  postedAt: string | null;
  createdAt: string;
  purchaseOrder: {
    id: string;
    poNumber: string;
    revisionNumber: number;
    status: string;
    expectedDeliveryDate: string;
    currency: string;
    totalAmount: string;
  };
  supplier: {
    id: string;
    supplierCode: string;
    legalName: string;
    performanceScore: string;
    onTimeDeliveryRate: string;
    qualityRating: string;
  } | null;
  warehouse: {
    id: string;
    code: string;
    name: string;
  } | null;
  receivedByUser: {
    id: string;
    fullName: string;
    email: string;
  } | null;
  items: GrnDetailItem[];
  stockMovements: GrnLedgerEntry[];
}

interface PoOption {
  id: string;
  poNumber: string;
  revisionNumber: number;
  supplierName: string;
  warehouseId: string;
  warehouseName: string;
  status: string;
}

interface PoDetailItemForGrn {
  id: string;
  lineNumber: number;
  productId: string;
  productSku: string;
  productName: string;
  unit: string;
  quantityOrdered: string;
  quantityReceived: string;
}

interface DraftLineState {
  poItemId: string;
  lineNumber: number;
  productSku: string;
  productName: string;
  unit: string;
  quantityOrdered: number;
  alreadyReceived: number;
  remaining: number;
  quantityReceived: string;
  quantityAccepted: string;
  quantityDamaged: string;
  quantityRejected: string;
  batchNumber: string;
  expiryDate: string;
}

interface WarehouseOption {
  id: string;
  code: string;
  name: string;
}

function num(v: string | number | null | undefined): number {
  const n = typeof v === "string" ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export default function GrnsPage() {
  const { user } = useSession();
  const canRead = hasPermission(user.role, "grn:read");
  const canManage = hasPermission(user.role, "grn:manage");
  const canPost = hasPermission(user.role, "grn:post");

  const [grns, setGrns] = React.useState<GrnSummaryRow[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  const [search, setSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("");
  const [poFilter, setPoFilter] = React.useState("");
  const [page, setPage] = React.useState(1);
  const [total, setTotal] = React.useState(0);
  const pageSize = 15;

  const [poFilterOptions, setPoFilterOptions] = React.useState<PoOption[]>([]);
  const [warehousesList, setWarehousesList] = React.useState<WarehouseOption[]>([]);

  // Create GRN modal state
  const [createOpen, setCreateOpen] = React.useState(false);
  const [receivablePos, setReceivablePos] = React.useState<PoOption[]>([]);
  const [selectedPoId, setSelectedPoId] = React.useState("");
  const [selectedWhId, setSelectedWhId] = React.useState("");
  const [challanNumber, setChallanNumber] = React.useState("");
  const [grnNotes, setGrnNotes] = React.useState("");
  const [draftLines, setDraftLines] = React.useState<DraftLineState[]>([]);
  const [poItemsLoading, setPoItemsLoading] = React.useState(false);
  const [createSubmitting, setCreateSubmitting] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);

  // Detail modal state
  const [detailOpen, setDetailOpen] = React.useState(false);
  const [detailLoading, setDetailLoading] = React.useState(false);
  const [detailError, setDetailError] = React.useState<string | null>(null);
  const [detail, setDetail] = React.useState<GrnDetailPayload | null>(null);
  const [postingId, setPostingId] = React.useState<string | null>(null);

  const loadGrns = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
      });
      if (search.trim()) params.set("search", search.trim());
      if (statusFilter) params.set("status", statusFilter);
      if (poFilter) params.set("purchaseOrderId", poFilter);

      const res = await apiFetchWithMeta<GrnSummaryRow[]>(
        `/api/v1/grns?${params.toString()}`
      );
      setGrns(extractCollection<GrnSummaryRow>(res.data));
      setTotal(res.meta.pagination?.total ?? 0);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Failed to load GRNs.");
    } finally {
      setLoading(false);
    }
  }, [page, poFilter, search, statusFilter]);

  const loadReferenceData = React.useCallback(async () => {
    try {
      const [poRes, whRes] = await Promise.all([
        apiFetch<PoOption[]>("/api/v1/purchase-orders?pageSize=100"),
        apiFetch<WarehouseOption[]>("/api/v1/warehouses"),
      ]);
      setPoFilterOptions(extractCollection<PoOption>(poRes));
      setWarehousesList(extractCollection<WarehouseOption>(whRes));
    } catch {
      // Non-fatal reference load
    }
  }, []);

  React.useEffect(() => {
    if (!canRead) {
      setLoading(false);
      return;
    }
    loadGrns();
  }, [canRead, loadGrns]);

  React.useEffect(() => {
    if (!canRead) return;
    loadReferenceData();
  }, [canRead, loadReferenceData]);

  const openCreateModal = async () => {
    setCreateError(null);
    setSelectedPoId("");
    setSelectedWhId("");
    setChallanNumber("");
    setGrnNotes("");
    setDraftLines([]);
    setCreateOpen(true);

    try {
      const res = await apiFetch<PoOption[]>(
        "/api/v1/purchase-orders?status=ISSUED,ACKNOWLEDGED,PARTIALLY_RECEIVED&pageSize=100"
      );
      const rows = extractCollection<PoOption>(res);
      setReceivablePos(rows);
      if (rows[0]) {
        await handleSelectPo(rows[0].id);
      }
    } catch (err) {
      setCreateError(
        err instanceof Error ? err.message : "Failed to load receivable Purchase Orders."
      );
    }
  };

  const handleSelectPo = async (poId: string) => {
    setSelectedPoId(poId);
    setDraftLines([]);
    if (!poId) return;

    setPoItemsLoading(true);
    setCreateError(null);
    try {
      const poDetail = await apiFetch<{
        warehouseId: string;
        items: PoDetailItemForGrn[];
      }>(`/api/v1/purchase-orders/${poId}`);

      setSelectedWhId(poDetail.warehouseId);
      const lines: DraftLineState[] = (poDetail.items ?? []).map((item) => {
        const ordered = num(item.quantityOrdered);
        const recd = num(item.quantityReceived);
        const rem = Math.max(0, Number((ordered - recd).toFixed(4)));
        return {
          poItemId: item.id,
          lineNumber: item.lineNumber,
          productSku: item.productSku,
          productName: item.productName,
          unit: item.unit,
          quantityOrdered: ordered,
          alreadyReceived: recd,
          remaining: rem,
          quantityReceived: rem > 0 ? String(rem) : "0",
          quantityAccepted: rem > 0 ? String(rem) : "0",
          quantityDamaged: "0",
          quantityRejected: "0",
          batchNumber: "",
          expiryDate: "",
        };
      });
      setDraftLines(lines);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to load PO line items.");
    } finally {
      setPoItemsLoading(false);
    }
  };

  const updateDraftLine = (
    poItemId: string,
    field: keyof DraftLineState,
    value: string
  ) => {
    setDraftLines((prev) =>
      prev.map((line) => {
        if (line.poItemId !== poItemId) return line;
        return { ...line, [field]: value };
      })
    );
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateError(null);

    const activeItems = draftLines.filter((l) => num(l.quantityReceived) > 0);
    if (activeItems.length === 0) {
      setCreateError("Enter a received quantity (> 0) for at least one PO line item.");
      return;
    }

    for (const line of activeItems) {
      const rec = num(line.quantityReceived);
      const acc = num(line.quantityAccepted);
      const dmg = num(line.quantityDamaged);
      const rej = num(line.quantityRejected);
      if (Math.abs(acc + dmg + rej - rec) > 0.0001) {
        setCreateError(
          `Line ${line.lineNumber} (${line.productSku}): Accepted + Damaged + Rejected (${(acc + dmg + rej).toFixed(2)}) must equal Received (${rec.toFixed(2)}).`
        );
        return;
      }
      if (acc > line.remaining + 0.0001) {
        setCreateError(
          `Line ${line.lineNumber} (${line.productSku}): Accepted quantity (${acc}) exceeds remaining PO quantity (${line.remaining}).`
        );
        return;
      }
    }

    setCreateSubmitting(true);
    try {
      const created = await apiFetch<{ id: string; grnNumber: string }>("/api/v1/grns", {
        method: "POST",
        json: {
          purchaseOrderId: selectedPoId,
          warehouseId: selectedWhId || undefined,
          deliveryChallanNumber: challanNumber.trim() || null,
          notes: grnNotes.trim() || null,
          items: activeItems.map((l) => ({
            poItemId: l.poItemId,
            quantityReceived: num(l.quantityReceived),
            quantityAccepted: num(l.quantityAccepted),
            quantityDamaged: num(l.quantityDamaged),
            quantityRejected: num(l.quantityRejected),
            batchNumber: l.batchNumber.trim() || null,
            expiryDate: l.expiryDate.trim() || null,
          })),
        },
      });
      setCreateOpen(false);
      setBanner(
        `GRN ${created.grnNumber} created as DRAFT. Review and post to update stock ledger.`
      );
      await loadGrns();
      await openDetailModal(created.id);
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : "Failed to create GRN draft.");
    } finally {
      setCreateSubmitting(false);
    }
  };

  const openDetailModal = async (grnId: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailError(null);
    setDetail(null);
    try {
      const res = await apiFetch<GrnDetailPayload>(`/api/v1/grns/${grnId}`);
      setDetail(res);
    } catch (err) {
      setDetailError(err instanceof Error ? err.message : "Failed to load GRN details.");
    } finally {
      setDetailLoading(false);
    }
  };

  const handlePostGrn = async (grnId: string) => {
    setPostingId(grnId);
    setDetailError(null);
    setError(null);
    try {
      const res = await apiFetch<{ grnNumber: string; purchaseOrderStatus: string }>(
        `/api/v1/grns/${grnId}/post`,
        { method: "POST" }
      );
      setBanner(
        `GRN ${res.grnNumber} posted to immutable stock ledger. Linked PO status updated to ${res.purchaseOrderStatus}.`
      );
      await Promise.all([loadGrns(), loadReferenceData()]);
      if (detailOpen && detail?.id === grnId) {
        await openDetailModal(grnId);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Failed to post GRN.";
      if (detailOpen) {
        setDetailError(msg);
      } else {
        setError(msg);
      }
    } finally {
      setPostingId(null);
    }
  };

  if (!canRead) {
    return (
      <ErrorState
        title="Access restricted"
        message="You do not have permission to view Goods Receipt Notes."
      />
    );
  }

  const columns: DataTableColumn<GrnSummaryRow>[] = [
    {
      key: "grnNumber",
      header: "GRN #",
      render: (row) => (
        <div className="whitespace-nowrap">
          <div className="font-mono text-xs font-semibold text-[var(--text)]">{row.grnNumber}</div>
          {row.deliveryChallanNumber ? (
            <div className="text-xs text-[var(--text-muted)]">
              DC: {row.deliveryChallanNumber}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: "poNumber",
      header: "Purchase Order",
      render: (row) => (
        <div className="whitespace-nowrap">
          <div className="font-mono text-xs font-medium text-[var(--text)]">{row.poNumber}</div>
          <div className="mt-0.5">
            <StatusBadge status={row.poStatus} />
          </div>
        </div>
      ),
    },
    {
      key: "supplier",
      header: "Supplier",
      render: (row) => (
        <div>
          <div className="font-medium text-[var(--text)]">{row.supplierName}</div>
          <div className="text-xs text-[var(--text-muted)]">{row.supplierCode}</div>
        </div>
      ),
    },
    {
      key: "warehouse",
      header: "Warehouse",
      render: (row) => (
        <div>
          <div className="font-medium text-[var(--text)]">{row.warehouseCode}</div>
          <div className="text-xs text-[var(--text-muted)]">{row.warehouseName}</div>
        </div>
      ),
    },
    {
      key: "quantities",
      header: "Rec / Acc / Dmg / Rej",
      align: "right",
      render: (row) => (
        <div className="text-xs tabular-nums">
          <span className="font-semibold text-[var(--text)]">
            {num(row.summary.totalReceived)}
          </span>
          {" / "}
          <span className="font-semibold text-emerald-600 dark:text-emerald-400">
            {num(row.summary.totalAccepted)}
          </span>
          {" / "}
          <span className="text-amber-600 dark:text-amber-400">
            {num(row.summary.totalDamaged)}
          </span>
          {" / "}
          <span className="text-red-600 dark:text-red-400">
            {num(row.summary.totalRejected)}
          </span>
        </div>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (row) => <StatusBadge status={row.status} />,
    },
    {
      key: "dates",
      header: "Received / Posted",
      render: (row) => (
        <div className="text-xs text-[var(--text-muted)]">
          <div>Rec: {formatDateTime(row.receivedAt)}</div>
          {row.postedAt ? (
            <div className="text-emerald-600 dark:text-emerald-400">
              Post: {formatDateTime(row.postedAt)}
            </div>
          ) : null}
        </div>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (row) => (
        <div className="flex justify-end gap-1.5" onClick={(e) => e.stopPropagation()}>
          <Button
            size="sm"
            variant="outline"
            onClick={() => openDetailModal(row.id)}
            leftIcon={<Eye className="h-3.5 w-3.5" />}
          >
            View
          </Button>
          {row.status === "DRAFT" && canPost ? (
            <Button
              size="sm"
              variant="primary"
              loading={postingId === row.id}
              onClick={() => handlePostGrn(row.id)}
              leftIcon={<Send className="h-3.5 w-3.5" />}
            >
              Post
            </Button>
          ) : null}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[var(--text)]">
            Goods Receipt Notes (GRNs)
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Inspect incoming deliveries, record accepted/damaged/rejected quantities with batch
            tracking, and post to the immutable stock ledger.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button
            variant="outline"
            size="sm"
            onClick={loadGrns}
            leftIcon={<RefreshCw className="h-4 w-4" />}
          >
            Refresh
          </Button>
          <Link href="/inventory">
            <Button variant="outline" size="sm">
              View Stock Ledger
            </Button>
          </Link>
          {canManage ? (
            <Button
              variant="primary"
              size="sm"
              onClick={openCreateModal}
              leftIcon={<Plus className="h-4 w-4" />}
            >
              Create GRN
            </Button>
          ) : null}
        </div>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}

      <DataTable
        columns={columns}
        data={grns}
        keyExtractor={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={loadGrns}
        onRowClick={(r) => openDetailModal(r.id)}
        searchValue={search}
        onSearchChange={(v) => {
          setSearch(v);
          setPage(1);
        }}
        searchPlaceholder="Search GRN #, PO #, supplier, challan..."
        emptyTitle="No Goods Receipt Notes found"
        emptyDescription="Create a GRN against an Issued, Acknowledged, or Partially Received Purchase Order."
        emptyAction={
          canManage ? (
            <Button size="sm" onClick={openCreateModal} leftIcon={<Plus className="h-4 w-4" />}>
              Create GRN
            </Button>
          ) : undefined
        }
        filterSlot={
          <div className="flex flex-wrap items-center gap-2">
            <Select
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              placeholder="All Statuses"
              options={GRN_STATUSES.map((s) => ({ label: s, value: s }))}
              className="w-40"
            />
            <Select
              value={poFilter}
              onChange={(e) => {
                setPoFilter(e.target.value);
                setPage(1);
              }}
              placeholder="All Purchase Orders"
              options={poFilterOptions.map((po) => ({
                label: `${po.poNumber} (${po.supplierName})`,
                value: po.id,
              }))}
              className="w-56"
            />
          </div>
        }
        pagination={{
          page,
          pageSize,
          total,
          onPageChange: setPage,
        }}
      />

      {/* Modal: Create GRN Draft */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Create Goods Receipt Note (Draft)"
        description="Stock increases ONLY when the GRN is posted to the ledger after inspection."
        size="xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button
              type="submit"
              form="create-grn-form"
              loading={createSubmitting}
              disabled={!selectedPoId || draftLines.length === 0}
            >
              Save GRN Draft
            </Button>
          </>
        }
      >
        <form id="create-grn-form" onSubmit={handleCreateSubmit} className="space-y-4">
          {createError ? <ErrorState message={createError} /> : null}

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <FormField label="Purchase Order" required>
              <Select
                value={selectedPoId}
                onChange={(e) => handleSelectPo(e.target.value)}
                placeholder="Select Issued / Ack PO..."
                options={receivablePos.map((po) => ({
                  label: `${po.poNumber} — ${po.supplierName} (${po.status})`,
                  value: po.id,
                }))}
                required
              />
            </FormField>
            <FormField label="Receiving Warehouse" required>
              <Select
                value={selectedWhId}
                onChange={(e) => setSelectedWhId(e.target.value)}
                placeholder="Select warehouse..."
                options={warehousesList.map((w) => ({
                  label: `${w.code} — ${w.name}`,
                  value: w.id,
                }))}
                required
              />
            </FormField>
            <FormField label="Delivery Challan /LR #">
              <Input
                value={challanNumber}
                onChange={(e) => setChallanNumber(e.target.value)}
                placeholder="e.g. DC-2026-881"
              />
            </FormField>
          </div>

          <FormField label="Inspection / Receiving Notes">
            <Textarea
              value={grnNotes}
              onChange={(e) => setGrnNotes(e.target.value)}
              placeholder="Packaging condition, gate entry reference, inspection comments..."
            />
          </FormField>

          {poItemsLoading ? (
            <LoadingState compact message="Loading PO line items..." />
          ) : draftLines.length > 0 ? (
            <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-muted)]">
                    <th className="px-3 py-2 font-semibold">Line / Item</th>
                    <th className="px-3 py-2 text-right font-semibold">Ord / Rem</th>
                    <th className="px-3 py-2 font-semibold">Received</th>
                    <th className="px-3 py-2 font-semibold">Accepted</th>
                    <th className="px-3 py-2 font-semibold">Damaged</th>
                    <th className="px-3 py-2 font-semibold">Rejected</th>
                    <th className="px-3 py-2 font-semibold">Batch #</th>
                    <th className="px-3 py-2 font-semibold">Expiry Date</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border)]">
                  {draftLines.map((line) => (
                    <tr key={line.poItemId}>
                      <td className="px-3 py-2">
                        <div className="font-medium text-[var(--text)]">
                          #{line.lineNumber} {line.productName}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                          {line.productSku} ({line.unit})
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">
                        <div>{line.quantityOrdered} ord</div>
                        <div className="font-semibold text-[var(--text)]">
                          {line.remaining} rem
                        </div>
                      </td>
                      <td className="px-3 py-2 w-24">
                        <Input
                          type="number"
                          step="0.0001"
                          min="0"
                          value={line.quantityReceived}
                          onChange={(e) =>
                            updateDraftLine(line.poItemId, "quantityReceived", e.target.value)
                          }
                          className="h-8 text-xs"
                        />
                      </td>
                      <td className="px-3 py-2 w-24">
                        <Input
                          type="number"
                          step="0.0001"
                          min="0"
                          value={line.quantityAccepted}
                          onChange={(e) =>
                            updateDraftLine(line.poItemId, "quantityAccepted", e.target.value)
                          }
                          className="h-8 text-xs"
                        />
                      </td>
                      <td className="px-3 py-2 w-24">
                        <Input
                          type="number"
                          step="0.0001"
                          min="0"
                          value={line.quantityDamaged}
                          onChange={(e) =>
                            updateDraftLine(line.poItemId, "quantityDamaged", e.target.value)
                          }
                          className="h-8 text-xs"
                        />
                      </td>
                      <td className="px-3 py-2 w-24">
                        <Input
                          type="number"
                          step="0.0001"
                          min="0"
                          value={line.quantityRejected}
                          onChange={(e) =>
                            updateDraftLine(line.poItemId, "quantityRejected", e.target.value)
                          }
                          className="h-8 text-xs"
                        />
                      </td>
                      <td className="px-3 py-2 w-28">
                        <Input
                          value={line.batchNumber}
                          onChange={(e) =>
                            updateDraftLine(line.poItemId, "batchNumber", e.target.value)
                          }
                          placeholder="Batch #"
                          className="h-8 text-xs"
                        />
                      </td>
                      <td className="px-3 py-2 w-32">
                        <Input
                          type="date"
                          value={line.expiryDate}
                          onChange={(e) =>
                            updateDraftLine(line.poItemId, "expiryDate", e.target.value)
                          }
                          className="h-8 text-xs"
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : selectedPoId ? (
            <ErrorState message="Selected Purchase Order has no line items." />
          ) : (
            <p className="text-xs text-[var(--text-muted)]">
              No ISSUED, ACKNOWLEDGED, or PARTIALLY_RECEIVED Purchase Orders available for
              receiving.
            </p>
          )}
        </form>
      </Modal>

      {/* Modal: GRN Detail & Post Action */}
      <Modal
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={detail ? `Goods Receipt ${detail.grnNumber}` : "Goods Receipt Details"}
        description={
          detail
            ? `PO ${detail.purchaseOrder.poNumber} · ${detail.supplier?.legalName ?? ""}`
            : undefined
        }
        size="xl"
        footer={
          <>
            <Button variant="outline" onClick={() => setDetailOpen(false)}>
              Close
            </Button>
            {detail && detail.status === "DRAFT" && canPost ? (
              <Button
                variant="primary"
                loading={postingId === detail.id}
                onClick={() => handlePostGrn(detail.id)}
                leftIcon={<CheckCircle2 className="h-4 w-4" />}
              >
                Post GRN to Stock Ledger
              </Button>
            ) : null}
          </>
        }
      >
        {detailLoading ? (
          <LoadingState compact message="Loading GRN details..." />
        ) : detailError && !detail ? (
          <ErrorState message={detailError} />
        ) : detail ? (
          <div className="space-y-5">
            {detailError ? <ErrorState message={detailError} /> : null}

            {/* Metadata Grid */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
              <Card>
                <CardContent className="py-3">
                  <p className="text-xs text-[var(--text-muted)]">GRN Status</p>
                  <div className="mt-1">
                    <StatusBadge status={detail.status} />
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="py-3">
                  <p className="text-xs text-[var(--text-muted)]">Linked PO</p>
                  <p className="mt-1 font-semibold text-[var(--text)]">
                    {detail.purchaseOrder.poNumber}
                  </p>
                  <div className="mt-0.5">
                    <StatusBadge status={detail.purchaseOrder.status} />
                  </div>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="py-3">
                  <p className="text-xs text-[var(--text-muted)]">Warehouse</p>
                  <p className="mt-1 font-semibold text-[var(--text)]">
                    {detail.warehouse?.code ?? "—"}
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    {detail.warehouse?.name ?? ""}
                  </p>
                </CardContent>
              </Card>
              <Card>
                <CardContent className="py-3">
                  <p className="text-xs text-[var(--text-muted)]">Challan / Dates</p>
                  <p className="mt-1 text-xs font-medium text-[var(--text)]">
                    DC: {detail.deliveryChallanNumber || "—"}
                  </p>
                  <p className="text-xs text-[var(--text-muted)]">
                    Rec: {formatDate(detail.receivedAt)}
                  </p>
                </CardContent>
              </Card>
            </div>

            {detail.notes ? (
              <div className="rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/40 px-4 py-2.5 text-xs text-[var(--text-muted)]">
                <span className="font-semibold text-[var(--text)]">Notes: </span>
                {detail.notes}
              </div>
            ) : null}

            {/* Line Items */}
            <div>
              <h3 className="mb-2 text-sm font-semibold text-[var(--text)]">
                Inspected Line Items
              </h3>
              <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                <table className="w-full border-collapse text-left text-xs">
                  <thead>
                    <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-muted)]">
                      <th className="px-3 py-2 font-semibold">#</th>
                      <th className="px-3 py-2 font-semibold">Product</th>
                      <th className="px-3 py-2 text-right font-semibold">Ordered</th>
                      <th className="px-3 py-2 text-right font-semibold">Received</th>
                      <th className="px-3 py-2 text-right font-semibold">Accepted</th>
                      <th className="px-3 py-2 text-right font-semibold">Damaged</th>
                      <th className="px-3 py-2 text-right font-semibold">Rejected</th>
                      <th className="px-3 py-2 font-semibold">Batch / Expiry</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[var(--border)]">
                    {detail.items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-3 py-2 text-[var(--text-muted)]">
                          {item.lineNumber}
                        </td>
                        <td className="px-3 py-2">
                          <div className="font-medium text-[var(--text)]">
                            {item.productName}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">
                            {item.productSku} · {item.unit}
                          </div>
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-[var(--text-muted)]">
                          {num(item.quantityOrdered)}
                        </td>
                        <td className="px-3 py-2 text-right font-medium tabular-nums text-[var(--text)]">
                          {num(item.quantityReceived)}
                        </td>
                        <td className="px-3 py-2 text-right font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                          {num(item.quantityAccepted)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-amber-600 dark:text-amber-400">
                          {num(item.quantityDamaged)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-red-600 dark:text-red-400">
                          {num(item.quantityRejected)}
                        </td>
                        <td className="px-3 py-2">
                          {item.batchNumber ? (
                            <Badge variant="info">{item.batchNumber}</Badge>
                          ) : (
                            <span className="text-[var(--text-subtle)]">—</span>
                          )}
                          {item.expiryDate ? (
                            <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                              Exp: {item.expiryDate}
                            </div>
                          ) : null}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Posted Stock Movements */}
            {detail.stockMovements.length > 0 ? (
              <div>
                <h3 className="mb-2 flex items-center gap-1.5 text-sm font-semibold text-[var(--text)]">
                  <PackageCheck className="h-4 w-4 text-emerald-600" />
                  Posted Stock Ledger Entries ({detail.stockMovements.length})
                </h3>
                <div className="overflow-x-auto rounded-lg border border-[var(--border)]">
                  <table className="w-full border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--border)] bg-[var(--surface-muted)]/60 text-[var(--text-muted)]">
                        <th className="px-3 py-2 font-semibold">Product</th>
                        <th className="px-3 py-2 font-semibold">Type</th>
                        <th className="px-3 py-2 font-semibold">Batch</th>
                        <th className="px-3 py-2 text-right font-semibold">Qty Delta</th>
                        <th className="px-3 py-2 text-right font-semibold">Unit Cost</th>
                        <th className="px-3 py-2 text-right font-semibold">Value Delta</th>
                        <th className="px-3 py-2 text-right font-semibold">Balance After</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border)]">
                      {detail.stockMovements.map((m) => (
                        <tr key={m.id}>
                          <td className="px-3 py-2">
                            <span className="font-medium text-[var(--text)]">
                              {m.productSku}
                            </span>{" "}
                            <span className="text-[var(--text-muted)]">{m.productName}</span>
                          </td>
                          <td className="px-3 py-2">
                            <Badge variant="success">{m.movementType}</Badge>
                          </td>
                          <td className="px-3 py-2">{m.batchNumber || "—"}</td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
                            +{num(m.quantityDelta)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {formatCurrency(m.unitCost)}
                          </td>
                          <td className="px-3 py-2 text-right tabular-nums">
                            {formatCurrency(m.totalValueDelta)}
                          </td>
                          <td className="px-3 py-2 text-right font-semibold tabular-nums">
                            {num(m.balanceAfter)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
