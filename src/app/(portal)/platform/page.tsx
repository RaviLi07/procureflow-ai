"use client";

import * as React from "react";
import Link from "next/link";
import { Building2, Globe, Plus, Power, ShieldCheck, Users } from "lucide-react";
import { apiFetch, ApiClientError, extractCollection } from "@/lib/api-client";
import { hasPermission } from "@/lib/contracts/rbac";
import { formatDateTime } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { FormField, Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState, SuccessBanner } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

interface TenantRecord {
  id: string;
  name: string;
  slug: string;
  gstin?: string | null;
  pan?: string | null;
  currency: string;
  status: string;
  userCount?: number;
  createdAt: string;
}

interface PlatformMetrics {
  totalTenants?: number;
  activeTenants?: number;
  suspendedTenants?: number;
  totalUsers?: number;
  activeUsers?: number;
  totalRequisitions?: number;
  totalPurchaseOrders?: number;
  tenants?: {
    total?: number;
    active?: number;
    suspended?: number;
  };
  users?: {
    total?: number;
    active?: number;
  };
  procurement?: {
    requisitions?: number;
    purchaseOrders?: number;
    invoices?: number;
  };
}

function toSlug(value: string): string {
  return value
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export default function PlatformPage() {
  const { user } = useSession();
  const canManagePlatform = user.isSuperAdmin || hasPermission(user.role, "platform:manage");

  const [tenants, setTenants] = React.useState<TenantRecord[]>([]);
  const [metrics, setMetrics] = React.useState<PlatformMetrics | null>(null);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);
  const [banner, setBanner] = React.useState<string | null>(null);

  const [search, setSearch] = React.useState("");
  const [statusFilter, setStatusFilter] = React.useState("ALL");

  // Create tenant modal state
  const [createOpen, setCreateOpen] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [createError, setCreateError] = React.useState<string | null>(null);
  const [tenantName, setTenantName] = React.useState("");
  const [slug, setSlug] = React.useState("");
  const [slugTouched, setSlugTouched] = React.useState(false);
  const [gstin, setGstin] = React.useState("");
  const [pan, setPan] = React.useState("");
  const [currency, setCurrency] = React.useState("INR");
  const [adminName, setAdminName] = React.useState("");
  const [adminEmail, setAdminEmail] = React.useState("");
  const [adminPassword, setAdminPassword] = React.useState("");

  // Toggle status modal state
  const [statusTarget, setStatusTarget] = React.useState<TenantRecord | null>(null);
  const [updatingStatus, setUpdatingStatus] = React.useState(false);

  const loadPlatformData = React.useCallback(async () => {
    if (!canManagePlatform) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const [tenantsRes, metricsRes] = await Promise.all([
        apiFetch<unknown>("/api/v1/platform/tenants"),
        apiFetch<PlatformMetrics>("/api/v1/platform/metrics").catch(() => null),
      ]);
      setTenants(extractCollection<TenantRecord>(tenantsRes, ["tenants", "items"]));
      setMetrics(metricsRes);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load platform tenants and metrics."
      );
    } finally {
      setLoading(false);
    }
  }, [canManagePlatform]);

  React.useEffect(() => {
    void loadPlatformData();
  }, [loadPlatformData]);

  const filteredTenants = React.useMemo(() => {
    const q = search.trim().toLowerCase();
    return tenants.filter((t) => {
      const matchesStatus =
        statusFilter === "ALL" || t.status.toUpperCase() === statusFilter;
      const matchesQuery =
        !q ||
        t.name.toLowerCase().includes(q) ||
        t.slug.toLowerCase().includes(q) ||
        (t.gstin ?? "").toLowerCase().includes(q);
      return matchesStatus && matchesQuery;
    });
  }, [tenants, search, statusFilter]);

  async function handleCreateTenant(e: React.FormEvent) {
    e.preventDefault();
    setCreateError(null);

    if (!tenantName.trim() || !slug.trim() || !adminEmail.trim() || !adminName.trim()) {
      setCreateError("Organization name, slug, admin name, and admin email are required.");
      return;
    }
    if (adminPassword.length < 8) {
      setCreateError("Admin password must be at least 8 characters.");
      return;
    }

    setCreating(true);
    try {
      await apiFetch("/api/v1/platform/tenants", {
        method: "POST",
        json: {
          name: tenantName.trim(),
          tenantName: tenantName.trim(),
          slug: slug.trim().toLowerCase(),
          ...(gstin.trim() ? { gstin: gstin.trim().toUpperCase() } : {}),
          ...(pan.trim() ? { pan: pan.trim().toUpperCase() } : {}),
          currency,
          adminFullName: adminName.trim(),
          fullName: adminName.trim(),
          adminEmail: adminEmail.trim().toLowerCase(),
          email: adminEmail.trim().toLowerCase(),
          adminPassword,
          password: adminPassword,
        },
      });
      setCreateOpen(false);
      setTenantName("");
      setSlug("");
      setSlugTouched(false);
      setGstin("");
      setPan("");
      setAdminName("");
      setAdminEmail("");
      setAdminPassword("");
      setBanner("Tenant organization provisioned successfully.");
      await loadPlatformData();
    } catch (err) {
      setCreateError(
        err instanceof ApiClientError ? err.message : "Failed to provision tenant."
      );
    } finally {
      setCreating(false);
    }
  }

  async function handleToggleTenantStatus() {
    if (!statusTarget) return;
    const nextStatus = statusTarget.status.toUpperCase() === "ACTIVE" ? "SUSPENDED" : "ACTIVE";
    setUpdatingStatus(true);
    setError(null);
    try {
      await apiFetch(`/api/v1/platform/tenants/${statusTarget.id}`, {
        method: "PATCH",
        json: { status: nextStatus },
      });
      setBanner(`Tenant "${statusTarget.name}" marked as ${nextStatus}.`);
      setStatusTarget(null);
      await loadPlatformData();
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to update tenant status."
      );
      setStatusTarget(null);
    } finally {
      setUpdatingStatus(false);
    }
  }

  if (!canManagePlatform) {
    return (
      <ErrorState
        title="Platform access restricted"
        message="Only Super Administrators can access multi-tenant platform governance."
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

  const totalTenantsCount = metrics?.totalTenants ?? tenants.length;
  const activeTenantsCount =
    metrics?.activeTenants ??
    tenants.filter((t) => t.status.toUpperCase() === "ACTIVE").length;
  const suspendedTenantsCount =
    metrics?.suspendedTenants ??
    tenants.filter((t) => t.status.toUpperCase() === "SUSPENDED").length;

  const columns: DataTableColumn<TenantRecord>[] = [
    {
      key: "name",
      header: "Organization",
      render: (t) => (
        <div>
          <p className="font-medium text-[var(--text)]">{t.name}</p>
          <p className="font-mono text-xs text-[var(--text-muted)]">{t.slug}</p>
        </div>
      ),
    },
    {
      key: "tax",
      header: "Tax IDs",
      render: (t) => (
        <div className="font-mono text-xs text-[var(--text-muted)]">
          <div>GSTIN: {t.gstin || "—"}</div>
          <div>PAN: {t.pan || "—"}</div>
        </div>
      ),
    },
    {
      key: "currency",
      header: "Currency",
      render: (t) => <span className="font-mono text-xs font-medium">{t.currency}</span>,
    },
    {
      key: "status",
      header: "Status",
      render: (t) => <StatusBadge status={t.status} />,
    },
    {
      key: "createdAt",
      header: "Provisioned",
      render: (t) => (
        <span className="font-mono text-xs text-[var(--text-muted)]">
          {formatDateTime(t.createdAt)}
        </span>
      ),
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (t) => {
        const isActive = t.status.toUpperCase() === "ACTIVE";
        return (
          <Button
            size="sm"
            variant={isActive ? "outline" : "primary"}
            onClick={() => setStatusTarget(t)}
            leftIcon={<Power className="h-3.5 w-3.5" />}
          >
            {isActive ? "Suspend" : "Activate"}
          </Button>
        );
      },
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
            Platform Tenant Console
          </h1>
          <p className="text-sm text-[var(--text-muted)]">
            Super Admin governance for multi-tenant provisioning, status control, and platform metrics.
          </p>
        </div>
        <Button
          variant="primary"
          onClick={() => setCreateOpen(true)}
          leftIcon={<Plus className="h-4 w-4" />}
        >
          Provision Tenant
        </Button>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}

      {/* Platform Metrics */}
      {loading && !tenants.length ? (
        <Card>
          <LoadingState compact message="Loading platform metrics..." />
        </Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <Card>
            <CardContent className="flex items-start justify-between pt-4">
              <div>
                <p className="text-xs font-medium text-[var(--text-muted)]">Total Tenants</p>
                <p className="mt-1 text-2xl font-bold tabular-nums">{totalTenantsCount}</p>
              </div>
              <div className="rounded-lg bg-[var(--primary-soft)] p-2 text-[var(--primary)]">
                <Globe className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between pt-4">
              <div>
                <p className="text-xs font-medium text-[var(--text-muted)]">Active Tenants</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-[var(--success)]">
                  {activeTenantsCount}
                </p>
              </div>
              <div className="rounded-lg bg-[var(--success-soft)] p-2 text-[var(--success)]">
                <ShieldCheck className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between pt-4">
              <div>
                <p className="text-xs font-medium text-[var(--text-muted)]">Suspended Tenants</p>
                <p className="mt-1 text-2xl font-bold tabular-nums text-[var(--danger)]">
                  {suspendedTenantsCount}
                </p>
              </div>
              <div className="rounded-lg bg-[var(--danger-soft)] p-2 text-[var(--danger)]">
                <Building2 className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>

          <Card>
            <CardContent className="flex items-start justify-between pt-4">
              <div>
                <p className="text-xs font-medium text-[var(--text-muted)]">Platform Users</p>
                <p className="mt-1 text-2xl font-bold tabular-nums">
                  {metrics?.users?.total ?? metrics?.totalUsers ?? "—"}
                </p>
              </div>
              <div className="rounded-lg bg-[var(--info-soft)] p-2 text-[var(--info)]">
                <Users className="h-4 w-4" />
              </div>
            </CardContent>
          </Card>
        </div>
      )}

      {/* Tenants Table */}
      <DataTable
        columns={columns}
        data={filteredTenants}
        keyExtractor={(t) => t.id}
        loading={loading}
        error={error}
        onRetry={() => void loadPlatformData()}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search tenants by name, slug, or GSTIN..."
        filterSlot={
          <Select
            aria-label="Filter by tenant status"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            options={[
              { label: "All Statuses", value: "ALL" },
              { label: "Active", value: "ACTIVE" },
              { label: "Suspended", value: "SUSPENDED" },
            ]}
            className="w-40"
          />
        }
        emptyTitle="No matching tenants"
        emptyDescription="Provision a new tenant workspace or clear your search filter."
      />

      {/* Provision Tenant Modal */}
      <Modal
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Provision New Tenant"
        description="Creates an isolated organization and initial Company Admin account."
        size="lg"
      >
        <form onSubmit={handleCreateTenant} className="space-y-4">
          {createError ? <ErrorState title="Provisioning failed" message={createError} /> : null}

          <div className="grid gap-4 sm:grid-cols-2">
            <FormField label="Company Name" htmlFor="pt-name" required className="sm:col-span-2">
              <Input
                id="pt-name"
                required
                placeholder="Gamma Precision Engineering Ltd"
                value={tenantName}
                onChange={(e) => {
                  setTenantName(e.target.value);
                  if (!slugTouched) setSlug(toSlug(e.target.value));
                }}
              />
            </FormField>

            <FormField label="Tenant Slug" htmlFor="pt-slug" required>
              <Input
                id="pt-slug"
                required
                placeholder="gamma-precision"
                value={slug}
                onChange={(e) => {
                  setSlugTouched(true);
                  setSlug(toSlug(e.target.value));
                }}
              />
            </FormField>

            <FormField label="Currency" htmlFor="pt-currency" required>
              <Select
                id="pt-currency"
                value={currency}
                onChange={(e) => setCurrency(e.target.value)}
                options={[
                  { label: "INR", value: "INR" },
                  { label: "USD", value: "USD" },
                  { label: "EUR", value: "EUR" },
                  { label: "GBP", value: "GBP" },
                ]}
              />
            </FormField>

            <FormField label="GSTIN (Optional)" htmlFor="pt-gstin">
              <Input
                id="pt-gstin"
                placeholder="27AABCG1234D1Z9"
                value={gstin}
                onChange={(e) => setGstin(e.target.value)}
              />
            </FormField>

            <FormField label="PAN (Optional)" htmlFor="pt-pan">
              <Input
                id="pt-pan"
                placeholder="AABCG1234D"
                value={pan}
                onChange={(e) => setPan(e.target.value)}
              />
            </FormField>

            <FormField label="Initial Admin Full Name" htmlFor="pt-admin-name" required>
              <Input
                id="pt-admin-name"
                required
                placeholder="Vikram Desai"
                value={adminName}
                onChange={(e) => setAdminName(e.target.value)}
              />
            </FormField>

            <FormField label="Initial Admin Email" htmlFor="pt-admin-email" required>
              <Input
                id="pt-admin-email"
                type="email"
                required
                placeholder="admin@gamma.demo"
                value={adminEmail}
                onChange={(e) => setAdminEmail(e.target.value)}
              />
            </FormField>

            <FormField
              label="Initial Admin Password"
              htmlFor="pt-admin-pw"
              required
              className="sm:col-span-2"
            >
              <Input
                id="pt-admin-pw"
                type="password"
                required
                minLength={8}
                placeholder="Minimum 8 characters"
                value={adminPassword}
                onChange={(e) => setAdminPassword(e.target.value)}
              />
            </FormField>
          </div>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setCreateOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={creating}>
              Provision Tenant
            </Button>
          </div>
        </form>
      </Modal>

      {/* Status Confirmation Modal */}
      <Modal
        open={Boolean(statusTarget)}
        onClose={() => setStatusTarget(null)}
        title={
          statusTarget?.status.toUpperCase() === "ACTIVE"
            ? "Suspend Tenant Access"
            : "Activate Tenant Access"
        }
        size="sm"
        footer={
          <>
            <Button variant="outline" onClick={() => setStatusTarget(null)}>
              Cancel
            </Button>
            <Button
              variant={statusTarget?.status.toUpperCase() === "ACTIVE" ? "danger" : "primary"}
              loading={updatingStatus}
              onClick={() => void handleToggleTenantStatus()}
            >
              Confirm {statusTarget?.status.toUpperCase() === "ACTIVE" ? "Suspension" : "Activation"}
            </Button>
          </>
        }
      >
        <p className="text-sm text-[var(--text-muted)]">
          {statusTarget?.status.toUpperCase() === "ACTIVE"
            ? `Suspending "${statusTarget?.name}" immediately blocks all non-platform user sessions for this organization.`
            : `Activating "${statusTarget?.name}" restores workspace access for its members.`}
        </p>
      </Modal>
    </div>
  );
}
