"use client";

import * as React from "react";
import Link from "next/link";
import { Building2, FolderKanban, Plus, Save, UserPlus, Users, Wallet } from "lucide-react";
import { apiFetch, ApiClientError, extractCollection } from "@/lib/api-client";
import { ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import { getRoleLabel, hasPermission } from "@/lib/contracts/rbac";
import { formatCurrency, formatDate } from "@/lib/format";
import { useSession } from "@/components/layout/AppShell";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { FormField, Input } from "@/components/ui/input";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { ErrorState, LoadingState, SuccessBanner } from "@/components/ui/states";
import { DataTable, type DataTableColumn } from "@/components/ui/table";

type SettingsTab = "company" | "users" | "departments" | "budgets";

interface CompanySettings {
  id?: string;
  name: string;
  slug: string;
  gstin?: string | null;
  pan?: string | null;
  currency: string;
  fiscalYearStartMonth?: number;
  settings?: {
    approvalAutoEscalateHours?: number;
    threeWayMatchTolerancePct?: number;
    [key: string]: unknown;
  };
}

interface TenantUserRecord {
  id: string;
  membershipId?: string;
  userId?: string;
  email: string;
  fullName: string;
  role: RoleKey;
  roleKey?: RoleKey;
  departmentId?: string | null;
  departmentName?: string | null;
  status: string;
  membershipStatus?: string;
  createdAt?: string;
}

interface DepartmentRecord {
  id: string;
  code: string;
  name: string;
  managerUserId?: string | null;
  managerName?: string | null;
  isActive?: boolean;
  createdAt?: string;
}

interface BudgetRecord {
  id: string;
  departmentId: string;
  departmentName?: string;
  departmentCode?: string;
  fiscalYear: string;
  allocatedAmount: string | number;
  reservedAmount: string | number;
  spentAmount: string | number;
}

const TENANT_ASSIGNABLE_ROLES = ROLE_KEYS.filter((r) => r !== "SUPER_ADMIN");

function toNum(v: string | number | null | undefined): number {
  const n = typeof v === "string" ? Number(v) : Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export default function SettingsPage() {
  const { user, refreshUser } = useSession();

  const canReadSettings = hasPermission(user.role, "settings:read");
  const canWriteSettings = hasPermission(user.role, "settings:write");
  const canReadUsers = hasPermission(user.role, "users:read");
  const canManageUsers = hasPermission(user.role, "users:manage");

  const hasAnyAccess = canReadSettings || canReadUsers;

  const [activeTab, setActiveTab] = React.useState<SettingsTab>(
    canReadSettings ? "company" : "users"
  );
  const [banner, setBanner] = React.useState<string | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(true);

  // Company profile form
  const [companyName, setCompanyName] = React.useState(user.tenantName);
  const [companySlug, setCompanySlug] = React.useState(user.tenantSlug);
  const [gstin, setGstin] = React.useState("");
  const [pan, setPan] = React.useState("");
  const [currency, setCurrency] = React.useState("INR");
  const [fiscalMonth, setFiscalMonth] = React.useState("4");
  const [autoEscalateHours, setAutoEscalateHours] = React.useState("48");
  const [matchTolerancePct, setMatchTolerancePct] = React.useState("0");
  const [savingCompany, setSavingCompany] = React.useState(false);

  // Collections
  const [usersList, setUsersList] = React.useState<TenantUserRecord[]>([]);
  const [departments, setDepartments] = React.useState<DepartmentRecord[]>([]);
  const [budgets, setBudgets] = React.useState<BudgetRecord[]>([]);
  const [userSearch, setUserSearch] = React.useState("");

  // Invite User Modal
  const [inviteOpen, setInviteOpen] = React.useState(false);
  const [inviteSaving, setInviteSaving] = React.useState(false);
  const [inviteError, setInviteError] = React.useState<string | null>(null);
  const [inviteFullName, setInviteFullName] = React.useState("");
  const [inviteEmail, setInviteEmail] = React.useState("");
  const [inviteRole, setInviteRole] = React.useState<RoleKey>("PURCHASE_EXECUTIVE");
  const [inviteDeptId, setInviteDeptId] = React.useState("");
  const [invitePassword, setInvitePassword] = React.useState("");

  // Edit User Modal
  const [editUserTarget, setEditUserTarget] = React.useState<TenantUserRecord | null>(null);
  const [editRole, setEditRole] = React.useState<RoleKey>("PURCHASE_EXECUTIVE");
  const [editDeptId, setEditDeptId] = React.useState("");
  const [editStatus, setEditStatus] = React.useState("ACTIVE");
  const [editSaving, setEditSaving] = React.useState(false);

  // Create Department Modal
  const [deptOpen, setDeptOpen] = React.useState(false);
  const [deptSaving, setDeptSaving] = React.useState(false);
  const [deptError, setDeptError] = React.useState<string | null>(null);
  const [deptCode, setDeptCode] = React.useState("");
  const [deptName, setDeptName] = React.useState("");
  const [deptManagerId, setDeptManagerId] = React.useState("");

  // Create Budget Modal
  const [budgetOpen, setBudgetOpen] = React.useState(false);
  const [budgetSaving, setBudgetSaving] = React.useState(false);
  const [budgetError, setBudgetError] = React.useState<string | null>(null);
  const [budgetDeptId, setBudgetDeptId] = React.useState("");
  const [budgetFy, setBudgetFy] = React.useState("FY2026-27");
  const [budgetAmount, setBudgetAmount] = React.useState("");

  const loadAll = React.useCallback(async () => {
    if (!hasAnyAccess) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const tasks: Promise<void>[] = [];

      if (canReadSettings) {
        tasks.push(
          apiFetch<CompanySettings>("/api/v1/settings/company").then((data) => {
            if (!data) return;
            setCompanyName(data.name ?? user.tenantName);
            setCompanySlug(data.slug ?? user.tenantSlug);
            setGstin(data.gstin ?? "");
            setPan(data.pan ?? "");
            setCurrency(data.currency ?? "INR");
            setFiscalMonth(String(data.fiscalYearStartMonth ?? 4));
            setAutoEscalateHours(
              String(data.settings?.approvalAutoEscalateHours ?? 48)
            );
            setMatchTolerancePct(
              String(data.settings?.threeWayMatchTolerancePct ?? 0)
            );
          })
        );
      }

      if (canReadUsers) {
        tasks.push(
          apiFetch<unknown>("/api/v1/users").then((res) => {
            const rawList = extractCollection<
              Partial<TenantUserRecord> & { roleKey?: RoleKey; membershipStatus?: string; membershipId?: string }
            >(res, ["users", "items"]);
            setUsersList(
              rawList.map((row) => ({
                id: row.userId ?? row.id ?? row.membershipId ?? "",
                membershipId: row.membershipId,
                userId: row.userId ?? row.id,
                email: row.email ?? "",
                fullName: row.fullName ?? "",
                role: (row.role ?? row.roleKey ?? "PURCHASE_EXECUTIVE") as RoleKey,
                roleKey: (row.roleKey ?? row.role ?? "PURCHASE_EXECUTIVE") as RoleKey,
                departmentId: row.departmentId ?? null,
                departmentName: row.departmentName ?? null,
                status: row.status ?? row.membershipStatus ?? "ACTIVE",
                membershipStatus: row.membershipStatus ?? row.status ?? "ACTIVE",
                createdAt: row.createdAt,
              }))
            );
          })
        );
      }

      tasks.push(
        apiFetch<unknown>("/api/v1/departments")
          .then((res) => {
            setDepartments(extractCollection<DepartmentRecord>(res, ["departments", "items"]));
          })
          .catch(() => setDepartments([]))
      );

      tasks.push(
        apiFetch<unknown>("/api/v1/budgets")
          .then((res) => {
            setBudgets(extractCollection<BudgetRecord>(res, ["budgets", "items"]));
          })
          .catch(() => setBudgets([]))
      );

      await Promise.all(tasks);
    } catch (err) {
      setError(
        err instanceof ApiClientError
          ? err.message
          : "Unable to load organization settings."
      );
    } finally {
      setLoading(false);
    }
  }, [canReadSettings, canReadUsers, hasAnyAccess, user.tenantName, user.tenantSlug]);

  React.useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const deptMap = React.useMemo(() => {
    const map = new Map<string, DepartmentRecord>();
    for (const d of departments) map.set(d.id, d);
    return map;
  }, [departments]);

  const userMap = React.useMemo(() => {
    const map = new Map<string, TenantUserRecord>();
    for (const u of usersList) map.set(u.userId ?? u.id, u);
    return map;
  }, [usersList]);

  async function handleSaveCompany(e: React.FormEvent) {
    e.preventDefault();
    if (!canWriteSettings) return;
    setError(null);
    setBanner(null);
    setSavingCompany(true);
    try {
      await apiFetch("/api/v1/settings/company", {
        method: "PATCH",
        json: {
          name: companyName.trim(),
          gstin: gstin.trim() ? gstin.trim().toUpperCase() : null,
          pan: pan.trim() ? pan.trim().toUpperCase() : null,
          currency,
          fiscalYearStartMonth: Number(fiscalMonth),
          settings: {
            approvalAutoEscalateHours: Number(autoEscalateHours) || 48,
            threeWayMatchTolerancePct: Number(matchTolerancePct) || 0,
          },
        },
      });
      await refreshUser();
      setBanner("Company profile and procurement policies saved.");
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Failed to save company settings."
      );
    } finally {
      setSavingCompany(false);
    }
  }

  async function handleInviteUser(e: React.FormEvent) {
    e.preventDefault();
    setInviteError(null);
    if (!inviteFullName.trim() || !inviteEmail.trim()) {
      setInviteError("Full name and email address are required.");
      return;
    }

    setInviteSaving(true);
    try {
      await apiFetch("/api/v1/users/invite", {
        method: "POST",
        json: {
          fullName: inviteFullName.trim(),
          email: inviteEmail.trim().toLowerCase(),
          roleKey: inviteRole,
          departmentId: inviteDeptId || null,
          ...(invitePassword.trim() ? { password: invitePassword } : {}),
        },
      });
      setInviteOpen(false);
      setInviteFullName("");
      setInviteEmail("");
      setInviteRole("PURCHASE_EXECUTIVE");
      setInviteDeptId("");
      setInvitePassword("");
      setBanner("User added to workspace successfully.");
      await loadAll();
    } catch (err) {
      setInviteError(err instanceof ApiClientError ? err.message : "Failed to invite user.");
    } finally {
      setInviteSaving(false);
    }
  }

  async function handleUpdateUser(e: React.FormEvent) {
    e.preventDefault();
    if (!editUserTarget) return;
    setEditSaving(true);
    setError(null);
    try {
      const targetId = editUserTarget.userId ?? editUserTarget.id;
      await apiFetch(`/api/v1/users/${targetId}/role`, {
        method: "PATCH",
        json: {
          roleKey: editRole,
          departmentId: editDeptId || null,
          status: editStatus,
        },
      });
      setEditUserTarget(null);
      setBanner(`Updated access for ${editUserTarget.fullName}.`);
      await loadAll();
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : "Unable to update user.");
    } finally {
      setEditSaving(false);
    }
  }

  async function handleCreateDepartment(e: React.FormEvent) {
    e.preventDefault();
    setDeptError(null);
    if (!deptCode.trim() || !deptName.trim()) {
      setDeptError("Department code and name are required.");
      return;
    }
    setDeptSaving(true);
    try {
      await apiFetch("/api/v1/departments", {
        method: "POST",
        json: {
          code: deptCode.trim().toUpperCase(),
          name: deptName.trim(),
          managerUserId: deptManagerId || null,
        },
      });
      setDeptOpen(false);
      setDeptCode("");
      setDeptName("");
      setDeptManagerId("");
      setBanner("Department created.");
      await loadAll();
    } catch (err) {
      setDeptError(
        err instanceof ApiClientError ? err.message : "Failed to create department."
      );
    } finally {
      setDeptSaving(false);
    }
  }

  async function handleCreateBudget(e: React.FormEvent) {
    e.preventDefault();
    setBudgetError(null);
    const amountNum = Number(budgetAmount);
    if (!budgetDeptId || !budgetFy.trim() || !Number.isFinite(amountNum) || amountNum <= 0) {
      setBudgetError("Department, fiscal year, and a positive allocated amount are required.");
      return;
    }

    setBudgetSaving(true);
    try {
      await apiFetch("/api/v1/budgets", {
        method: "POST",
        json: {
          departmentId: budgetDeptId,
          fiscalYear: budgetFy.trim(),
          allocatedAmount: amountNum.toFixed(4),
        },
      });
      setBudgetOpen(false);
      setBudgetDeptId("");
      setBudgetAmount("");
      setBanner("Department budget allocated.");
      await loadAll();
    } catch (err) {
      setBudgetError(
        err instanceof ApiClientError ? err.message : "Failed to allocate budget."
      );
    } finally {
      setBudgetSaving(false);
    }
  }

  if (!hasAnyAccess) {
    return (
      <ErrorState
        title="Settings access restricted"
        message="You do not have permission to view or modify workspace administration settings."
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

  const filteredUsers = usersList.filter((u) => {
    const q = userSearch.trim().toLowerCase();
    if (!q) return true;
    const roleLabel = getRoleLabel(u.role ?? "PURCHASE_EXECUTIVE").toLowerCase();
    return (
      (u.fullName ?? "").toLowerCase().includes(q) ||
      (u.email ?? "").toLowerCase().includes(q) ||
      (u.role ?? "").toLowerCase().includes(q) ||
      roleLabel.includes(q)
    );
  });

  const userColumns: DataTableColumn<TenantUserRecord>[] = [
    {
      key: "user",
      header: "Member",
      render: (u) => (
        <div>
          <p className="font-medium text-[var(--text)]">{u.fullName}</p>
          <p className="font-mono text-xs text-[var(--text-muted)]">{u.email}</p>
        </div>
      ),
    },
    {
      key: "role",
      header: "Role",
      render: (u) => <StatusBadge role={u.role} />,
    },
    {
      key: "department",
      header: "Department",
      render: (u) => (
        <span className="text-xs text-[var(--text-muted)]">
          {u.departmentName ?? (u.departmentId ? deptMap.get(u.departmentId)?.name : null) ?? "—"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (u) => <StatusBadge status={u.status} />,
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      render: (u) =>
        canManageUsers ? (
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              setEditUserTarget(u);
              setEditRole(u.role);
              setEditDeptId(u.departmentId ?? "");
              setEditStatus(u.status);
            }}
          >
            Edit Role
          </Button>
        ) : (
          <span className="text-xs text-[var(--text-subtle)]">Read-only</span>
        ),
    },
  ];

  const departmentColumns: DataTableColumn<DepartmentRecord>[] = [
    {
      key: "code",
      header: "Code",
      render: (d) => <span className="font-mono text-xs font-semibold">{d.code}</span>,
    },
    {
      key: "name",
      header: "Department Name",
      render: (d) => <span className="font-medium text-[var(--text)]">{d.name}</span>,
    },
    {
      key: "manager",
      header: "Manager",
      render: (d) => (
        <span className="text-xs text-[var(--text-muted)]">
          {d.managerName ??
            (d.managerUserId ? userMap.get(d.managerUserId)?.fullName : null) ??
            "—"}
        </span>
      ),
    },
    {
      key: "status",
      header: "Status",
      render: (d) => <StatusBadge status={d.isActive === false ? "INACTIVE" : "ACTIVE"} />,
    },
    {
      key: "createdAt",
      header: "Created",
      render: (d) => (
        <span className="font-mono text-xs text-[var(--text-muted)]">
          {formatDate(d.createdAt)}
        </span>
      ),
    },
  ];

  const budgetColumns: DataTableColumn<BudgetRecord>[] = [
    {
      key: "department",
      header: "Department",
      render: (b) => {
        const dept = deptMap.get(b.departmentId);
        return (
          <div>
            <p className="font-medium text-[var(--text)]">
              {b.departmentName ?? dept?.name ?? "Department"}
            </p>
            <p className="font-mono text-xs text-[var(--text-muted)]">
              {b.departmentCode ?? dept?.code ?? b.departmentId.slice(0, 8)}
            </p>
          </div>
        );
      },
    },
    {
      key: "fiscalYear",
      header: "Fiscal Year",
      render: (b) => <span className="font-mono text-xs font-medium">{b.fiscalYear}</span>,
    },
    {
      key: "allocated",
      header: "Allocated",
      align: "right",
      render: (b) => (
        <span className="font-mono text-xs tabular-nums">
          {formatCurrency(b.allocatedAmount, currency)}
        </span>
      ),
    },
    {
      key: "reserved",
      header: "Reserved",
      align: "right",
      render: (b) => (
        <span className="font-mono text-xs tabular-nums text-[var(--warning)]">
          {formatCurrency(b.reservedAmount, currency)}
        </span>
      ),
    },
    {
      key: "spent",
      header: "Spent",
      align: "right",
      render: (b) => (
        <span className="font-mono text-xs tabular-nums text-[var(--text)]">
          {formatCurrency(b.spentAmount, currency)}
        </span>
      ),
    },
    {
      key: "available",
      header: "Available",
      align: "right",
      render: (b) => {
        const avail = Math.max(
          0,
          toNum(b.allocatedAmount) - toNum(b.reservedAmount) - toNum(b.spentAmount)
        );
        return (
          <span className="font-mono text-xs font-semibold tabular-nums text-[var(--success)]">
            {formatCurrency(avail, currency)}
          </span>
        );
      },
    },
  ];

  const tabs: Array<{
    key: SettingsTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }> = [
    ...(canReadSettings
      ? [{ key: "company" as const, label: "Company Profile", icon: Building2 }]
      : []),
    ...(canReadUsers
      ? [{ key: "users" as const, label: "Users & Roles", icon: Users }]
      : []),
    { key: "departments", label: "Departments", icon: FolderKanban },
    { key: "budgets", label: "Budgets", icon: Wallet },
  ];

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-xl font-bold tracking-tight text-[var(--text)] sm:text-2xl">
          Workspace Settings &amp; Administration
        </h1>
        <p className="text-sm text-[var(--text-muted)]">
          Configure organization profile, team access roles, departments, and fiscal budgets.
        </p>
      </div>

      {banner ? <SuccessBanner message={banner} onDismiss={() => setBanner(null)} /> : null}
      {error ? <ErrorState message={error} onRetry={() => void loadAll()} /> : null}

      {/* Tab Bar */}
      <div className="flex flex-wrap gap-1 border-b border-[var(--border)]">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`inline-flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                active
                  ? "border-[var(--primary)] text-[var(--primary)]"
                  : "border-transparent text-[var(--text-muted)] hover:text-[var(--text)]"
              }`}
            >
              <Icon className="h-4 w-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {loading ? (
        <Card>
          <LoadingState message="Loading workspace configuration..." />
        </Card>
      ) : null}

      {/* Tab 1: Company Profile */}
      {!loading && activeTab === "company" ? (
        <Card>
          <CardHeader>
            <CardTitle>Company Profile &amp; Governance Policies</CardTitle>
            <CardDescription>
              Tax identifiers, default currency, and automated procurement thresholds.
            </CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={handleSaveCompany} className="space-y-4">
              <div className="grid gap-4 sm:grid-cols-2">
                <FormField label="Company Name" htmlFor="set-name" required>
                  <Input
                    id="set-name"
                    required
                    disabled={!canWriteSettings}
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                  />
                </FormField>

                <FormField label="Workspace Slug" htmlFor="set-slug">
                  <Input id="set-slug" disabled value={companySlug} className="font-mono" />
                </FormField>

                <FormField label="GSTIN" htmlFor="set-gstin">
                  <Input
                    id="set-gstin"
                    disabled={!canWriteSettings}
                    placeholder="27AABCA1234F1Z5"
                    value={gstin}
                    onChange={(e) => setGstin(e.target.value)}
                  />
                </FormField>

                <FormField label="PAN" htmlFor="set-pan">
                  <Input
                    id="set-pan"
                    disabled={!canWriteSettings}
                    placeholder="AABCA1234F"
                    value={pan}
                    onChange={(e) => setPan(e.target.value)}
                  />
                </FormField>

                <FormField label="Base Currency" htmlFor="set-currency" required>
                  <Select
                    id="set-currency"
                    disabled={!canWriteSettings}
                    value={currency}
                    onChange={(e) => setCurrency(e.target.value)}
                    options={[
                      { label: "INR — Indian Rupee", value: "INR" },
                      { label: "USD — US Dollar", value: "USD" },
                      { label: "EUR — Euro", value: "EUR" },
                      { label: "GBP — British Pound", value: "GBP" },
                      { label: "AED — UAE Dirham", value: "AED" },
                    ]}
                  />
                </FormField>

                <FormField label="Fiscal Year Start Month" htmlFor="set-fy-month">
                  <Select
                    id="set-fy-month"
                    disabled={!canWriteSettings}
                    value={fiscalMonth}
                    onChange={(e) => setFiscalMonth(e.target.value)}
                    options={[
                      { label: "January", value: "1" },
                      { label: "April", value: "4" },
                      { label: "July", value: "7" },
                      { label: "October", value: "10" },
                    ]}
                  />
                </FormField>

                <FormField
                  label="Approval Auto-Escalate (Hours)"
                  htmlFor="set-escalate"
                  hint="Hours before pending approval steps trigger escalation alerts"
                >
                  <Input
                    id="set-escalate"
                    type="number"
                    min={1}
                    max={720}
                    disabled={!canWriteSettings}
                    value={autoEscalateHours}
                    onChange={(e) => setAutoEscalateHours(e.target.value)}
                  />
                </FormField>

                <FormField
                  label="3-Way Match Price Tolerance (%)"
                  htmlFor="set-tolerance"
                  hint="Allowed variance percentage during PO-GRN-Invoice matching"
                >
                  <Input
                    id="set-tolerance"
                    type="number"
                    min={0}
                    max={25}
                    step="0.1"
                    disabled={!canWriteSettings}
                    value={matchTolerancePct}
                    onChange={(e) => setMatchTolerancePct(e.target.value)}
                  />
                </FormField>
              </div>

              {canWriteSettings ? (
                <div className="flex justify-end pt-2">
                  <Button
                    type="submit"
                    loading={savingCompany}
                    leftIcon={<Save className="h-4 w-4" />}
                  >
                    Save Company Settings
                  </Button>
                </div>
              ) : null}
            </form>
          </CardContent>
        </Card>
      ) : null}

      {/* Tab 2: Users & Roles */}
      {!loading && activeTab === "users" ? (
        <DataTable
          columns={userColumns}
          data={filteredUsers}
          keyExtractor={(u) => u.userId ?? u.id}
          searchValue={userSearch}
          onSearchChange={setUserSearch}
          searchPlaceholder="Search members by name, email, or role..."
          actionsSlot={
            canManageUsers ? (
              <Button
                size="sm"
                onClick={() => setInviteOpen(true)}
                leftIcon={<UserPlus className="h-4 w-4" />}
              >
                Invite / Add User
              </Button>
            ) : null
          }
          emptyTitle="No workspace members found"
          emptyDescription="Invite procurement buyers, department managers, and finance reviewers."
        />
      ) : null}

      {/* Tab 3: Departments */}
      {!loading && activeTab === "departments" ? (
        <DataTable
          columns={departmentColumns}
          data={departments}
          keyExtractor={(d) => d.id}
          actionsSlot={
            canWriteSettings ? (
              <Button
                size="sm"
                onClick={() => setDeptOpen(true)}
                leftIcon={<Plus className="h-4 w-4" />}
              >
                New Department
              </Button>
            ) : null
          }
          emptyTitle="No departments created"
          emptyDescription="Create cost-center departments to structure requisitions and budgets."
        />
      ) : null}

      {/* Tab 4: Budgets */}
      {!loading && activeTab === "budgets" ? (
        <DataTable
          columns={budgetColumns}
          data={budgets}
          keyExtractor={(b) => b.id}
          actionsSlot={
            canWriteSettings ? (
              <Button
                size="sm"
                onClick={() => setBudgetOpen(true)}
                leftIcon={<Plus className="h-4 w-4" />}
              >
                Allocate Budget
              </Button>
            ) : null
          }
          emptyTitle="No budgets allocated"
          emptyDescription="Allocate fiscal budgets to departments to enforce PR spending limits."
        />
      ) : null}

      {/* Invite User Modal */}
      <Modal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title="Invite / Add Workspace Member"
        description="Assign an RBAC role and optional department scope."
      >
        <form onSubmit={handleInviteUser} className="space-y-4">
          {inviteError ? <ErrorState title="Invite failed" message={inviteError} /> : null}

          <FormField label="Full Name" htmlFor="inv-name" required>
            <Input
              id="inv-name"
              required
              placeholder="Meera Krishnan"
              value={inviteFullName}
              onChange={(e) => setInviteFullName(e.target.value)}
            />
          </FormField>

          <FormField label="Work Email" htmlFor="inv-email" required>
            <Input
              id="inv-email"
              type="email"
              required
              placeholder="meera@company.com"
              value={inviteEmail}
              onChange={(e) => setInviteEmail(e.target.value)}
            />
          </FormField>

          <FormField label="Role" htmlFor="inv-role" required>
            <Select
              id="inv-role"
              value={inviteRole}
              onChange={(e) => setInviteRole(e.target.value as RoleKey)}
              options={TENANT_ASSIGNABLE_ROLES.map((r) => ({
                label: getRoleLabel(r),
                value: r,
              }))}
            />
          </FormField>

          <FormField label="Department (Optional)" htmlFor="inv-dept">
            <Select
              id="inv-dept"
              value={inviteDeptId}
              onChange={(e) => setInviteDeptId(e.target.value)}
              options={[
                { label: "None / Cross-Department", value: "" },
                ...departments.map((d) => ({
                  label: `${d.code} — ${d.name}`,
                  value: d.id,
                })),
              ]}
            />
          </FormField>

          <FormField
            label="Initial Password (Optional)"
            htmlFor="inv-pw"
            hint="Leave blank to issue an invitation token, or set a temporary password (min 8 chars)."
          >
            <Input
              id="inv-pw"
              type="password"
              minLength={8}
              placeholder="Optional temporary password"
              value={invitePassword}
              onChange={(e) => setInvitePassword(e.target.value)}
            />
          </FormField>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setInviteOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={inviteSaving}>
              Add Member
            </Button>
          </div>
        </form>
      </Modal>

      {/* Edit User Role Modal */}
      <Modal
        open={Boolean(editUserTarget)}
        onClose={() => setEditUserTarget(null)}
        title={`Edit Member — ${editUserTarget?.fullName ?? ""}`}
        size="sm"
      >
        <form onSubmit={handleUpdateUser} className="space-y-4">
          <FormField label="Role" htmlFor="edit-role" required>
            <Select
              id="edit-role"
              value={editRole}
              onChange={(e) => setEditRole(e.target.value as RoleKey)}
              options={TENANT_ASSIGNABLE_ROLES.map((r) => ({
                label: getRoleLabel(r),
                value: r,
              }))}
            />
          </FormField>

          <FormField label="Department" htmlFor="edit-dept">
            <Select
              id="edit-dept"
              value={editDeptId}
              onChange={(e) => setEditDeptId(e.target.value)}
              options={[
                { label: "None / Cross-Department", value: "" },
                ...departments.map((d) => ({
                  label: `${d.code} — ${d.name}`,
                  value: d.id,
                })),
              ]}
            />
          </FormField>

          <FormField label="Membership Status" htmlFor="edit-status" required>
            <Select
              id="edit-status"
              value={editStatus}
              onChange={(e) => setEditStatus(e.target.value)}
              options={[
                { label: "Active", value: "ACTIVE" },
                { label: "Invited", value: "INVITED" },
                { label: "Suspended", value: "SUSPENDED" },
              ]}
            />
          </FormField>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setEditUserTarget(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={editSaving}>
              Save Changes
            </Button>
          </div>
        </form>
      </Modal>

      {/* Create Department Modal */}
      <Modal
        open={deptOpen}
        onClose={() => setDeptOpen(false)}
        title="Create Department"
        size="sm"
      >
        <form onSubmit={handleCreateDepartment} className="space-y-4">
          {deptError ? <ErrorState title="Department error" message={deptError} /> : null}

          <FormField label="Department Code" htmlFor="dept-code" required>
            <Input
              id="dept-code"
              required
              placeholder="ENG"
              value={deptCode}
              onChange={(e) => setDeptCode(e.target.value.toUpperCase())}
            />
          </FormField>

          <FormField label="Department Name" htmlFor="dept-name" required>
            <Input
              id="dept-name"
              required
              placeholder="R&D Engineering"
              value={deptName}
              onChange={(e) => setDeptName(e.target.value)}
            />
          </FormField>

          <FormField label="Department Manager (Optional)" htmlFor="dept-mgr">
            <Select
              id="dept-mgr"
              value={deptManagerId}
              onChange={(e) => setDeptManagerId(e.target.value)}
              options={[
                { label: "Unassigned", value: "" },
                ...usersList.map((u) => ({
                  label: `${u.fullName} (${u.email})`,
                  value: u.userId ?? u.id,
                })),
              ]}
            />
          </FormField>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setDeptOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={deptSaving}>
              Create Department
            </Button>
          </div>
        </form>
      </Modal>

      {/* Allocate Budget Modal */}
      <Modal
        open={budgetOpen}
        onClose={() => setBudgetOpen(false)}
        title="Allocate Department Budget"
        size="sm"
      >
        <form onSubmit={handleCreateBudget} className="space-y-4">
          {budgetError ? <ErrorState title="Budget error" message={budgetError} /> : null}

          <FormField label="Department" htmlFor="bgt-dept" required>
            <Select
              id="bgt-dept"
              required
              placeholder="Select a department"
              value={budgetDeptId}
              onChange={(e) => setBudgetDeptId(e.target.value)}
              options={departments.map((d) => ({
                label: `${d.code} — ${d.name}`,
                value: d.id,
              }))}
            />
          </FormField>

          <FormField label="Fiscal Year" htmlFor="bgt-fy" required>
            <Input
              id="bgt-fy"
              required
              placeholder="FY2026-27"
              value={budgetFy}
              onChange={(e) => setBudgetFy(e.target.value)}
            />
          </FormField>

          <FormField label={`Allocated Amount (${currency})`} htmlFor="bgt-amount" required>
            <Input
              id="bgt-amount"
              type="number"
              min="1"
              step="0.01"
              required
              placeholder="2500000"
              value={budgetAmount}
              onChange={(e) => setBudgetAmount(e.target.value)}
            />
          </FormField>

          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setBudgetOpen(false)}>
              Cancel
            </Button>
            <Button type="submit" loading={budgetSaving}>
              Allocate Budget
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
