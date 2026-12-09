"use client";

import * as React from "react";
import Link from "next/link";
import { Eye, RefreshCw } from "lucide-react";
import { ApiClientError, apiFetchWithMeta, extractCollection } from "@/lib/api-client";
import { hasPermission } from "@/lib/contracts/rbac";
import { formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { ErrorState } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

interface AuditLogEntry {
  id: string;
  tenantId?: string | null;
  actorUserId?: string | null;
  actorEmail?: string | null;
  actorName?: string | null;
  actorRole?: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  ipAddress?: string | null;
  requestId?: string | null;
  createdAt: string;
}

const ENTITY_FILTER_OPTIONS = [
  { label: "All Entities", value: "" },
  { label: "Tenant", value: "TENANT" },
  { label: "User", value: "USER" },
  { label: "Department", value: "DEPARTMENT" },
  { label: "Budget", value: "BUDGET" },
  { label: "Requisition", value: "REQUISITION" },
  { label: "Supplier", value: "SUPPLIER" },
  { label: "RFQ", value: "RFQ" },
  { label: "Purchase Order", value: "PURCHASE_ORDER" },
  { label: "GRN", value: "GRN" },
  { label: "Invoice", value: "INVOICE" },
];

export default function AuditLogsPage() {
  const { user } = useSession();
  const canReadAudit = hasPermission(user.role, "audit:read");

  const [logs, setLogs] = React.useState<AuditLogEntry[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [search, setSearch] = React.useState("");
  const [debouncedSearch, setDebouncedSearch] = React.useState("");
  const [entityFilter, setEntityFilter] = React.useState("");
  const [page, setPage] = React.useState(1);
  const pageSize = 20;
  const [total, setTotal] = React.useState(0);

  const [selectedLog, setSelectedLog] = React.useState<AuditLogEntry | null>(null);

  React.useEffect(() => {
    if (search === debouncedSearch) return;
    const timer = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [search, debouncedSearch]);

  const loadAuditLogs = React.useCallback(async () => {
    if (!canReadAudit) {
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
      if (entityFilter) params.set("entityType", entityFilter);

      const { data, meta } = await apiFetchWithMeta<unknown>(
        `/api/v1/audit-logs?${params.toString()}`
      );
      const list = extractCollection<AuditLogEntry>(data, ["logs", "auditLogs", "items"]);
      setLogs(list);
      setTotal(meta.pagination?.total ?? list.length);
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Unable to load audit trail."
      );
    } finally {
      setLoading(false);
    }
  }, [canReadAudit, page, pageSize, debouncedSearch, entityFilter]);

  React.useEffect(() => {
    void loadAuditLogs();
  }, [loadAuditLogs]);

  if (!canReadAudit) {
    return (
      <ErrorState
        title="Audit trail access restricted"
        message="Your assigned role does not have permission to inspect immutable audit logs."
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

  const columns: DataTableColumn<AuditLogEntry>[] = [
    {
      key: "timestamp",
      header: "Timestamp",
      render: (log) => (
        <span className="font-mono text-xs text-[var(--text-muted)] whitespace-nowrap">
          {formatDateTime(log.createdAt)}
        </span>
      ),
    },
    {
      key: "actor",
      header: "Actor",
      render: (log) => (
        <div className="space-y-1">
          <p className="text-xs font-medium text-[var(--text)]">
            {log.actorEmail ?? log.actorName ?? log.actorUserId?.slice(0, 8) ?? "System"}
          </p>
          {log.actorRole ? <StatusBadge role={log.actorRole} /> : null}
        </div>
      ),
    },
    {
      key: "action",
      header: "Action",
      render: (log) => (
        <span className="font-mono text-xs font-semibold text-[var(--text)]">
          {log.action}
        </span>
      ),
    },
    {
      key: "entity",
      header: "Entity",
      render: (log) => (
        <div className="space-y-0.5">
          <StatusBadge status={log.entityType} />
          {log.entityId ? (
            <p className="font-mono text-[11px] text-[var(--text-subtle)]">
              {log.entityId}
            </p>
          ) : null}
        </div>
      ),
    },
    {
      key: "request",
      header: "Request / IP",
      render: (log) => (
        <div className="font-mono text-[11px] text-[var(--text-muted)]">
          <div>{log.requestId ? log.requestId.slice(0, 16) : "—"}</div>
          <div>{log.ipAddress || "—"}</div>
        </div>
      ),
    },
    {
      key: "inspect",
      header: "State Diff",
      align: "right",
      render: (log) => (
        <Button
          size="sm"
          variant="outline"
          onClick={(e) => {
            e.stopPropagation();
            setSelectedLog(log);
          }}
          leftIcon={<Eye className="h-3.5 w-3.5" />}
        >
          Inspect
        </Button>
      ),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Immutable Audit Trail
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Append-only governance log recording state transitions, approvals, and administrative mutations.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          loading={loading}
          onClick={() => void loadAuditLogs()}
          leftIcon={<RefreshCw className="h-3.5 w-3.5" />}
        >
          Refresh
        </Button>
      </div>

      <DataTable
        columns={columns}
        data={logs}
        keyExtractor={(log) => log.id}
        loading={loading}
        error={error}
        onRetry={() => void loadAuditLogs()}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search action, entity ID, actor, or request ID..."
        filterSlot={
          <Select
            aria-label="Filter by entity type"
            value={entityFilter}
            onChange={(e) => {
              setEntityFilter(e.target.value);
              setPage(1);
            }}
            options={ENTITY_FILTER_OPTIONS}
            className="w-44"
          />
        }
        onRowClick={(log) => setSelectedLog(log)}
        pagination={{
          page,
          pageSize,
          total,
          onPageChange: setPage,
        }}
        emptyTitle="No audit records matched"
        emptyDescription="Try broadening your search query or selecting All Entities."
      />

      {/* State Snapshot Inspector Modal */}
      <Modal
        open={Boolean(selectedLog)}
        onClose={() => setSelectedLog(null)}
        title={`Audit Snapshot — ${selectedLog?.action ?? ""}`}
        description={
          selectedLog
            ? `${selectedLog.entityType} · ${formatDateTime(selectedLog.createdAt)}`
            : undefined
        }
        size="xl"
        footer={
          <Button variant="outline" onClick={() => setSelectedLog(null)}>
            Close
          </Button>
        }
      >
        {selectedLog ? (
          <div className="space-y-4">
            <div className="grid gap-3 rounded-lg border border-[var(--border)] bg-[var(--surface-muted)]/50 p-3 text-xs sm:grid-cols-3">
              <div>
                <span className="text-[var(--text-subtle)]">Entity ID</span>
                <p className="font-mono font-medium text-[var(--text)] break-all">
                  {selectedLog.entityId || "—"}
                </p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Actor Role</span>
                <p className="font-medium text-[var(--text)]">
                  {selectedLog.actorRole || "System"}
                </p>
              </div>
              <div>
                <span className="text-[var(--text-subtle)]">Request ID</span>
                <p className="font-mono text-[var(--text)] break-all">
                  {selectedLog.requestId || "—"}
                </p>
              </div>
            </div>

            <div className="grid gap-4 md:grid-cols-2">
              <div className="space-y-1.5">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  Before State
                </h4>
                <pre className="max-h-72 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-3 font-mono text-xs text-[var(--text)]">
                  {selectedLog.beforeState
                    ? JSON.stringify(selectedLog.beforeState, null, 2)
                    : "null (initial creation)"}
                </pre>
              </div>

              <div className="space-y-1.5">
                <h4 className="text-xs font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                  After State
                </h4>
                <pre className="max-h-72 overflow-auto rounded-lg border border-[var(--border)] bg-[var(--surface-muted)] p-3 font-mono text-xs text-[var(--text)]">
                  {selectedLog.afterState
                    ? JSON.stringify(selectedLog.afterState, null, 2)
                    : "null"}
                </pre>
              </div>
            </div>
          </div>
        ) : null}
      </Modal>
    </div>
  );
}
