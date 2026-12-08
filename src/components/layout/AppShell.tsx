"use client";

import * as React from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  BarChart3,
  Bot,
  Building2,
  CheckSquare,
  ChevronRight,
  ClipboardList,
  FileCheck2,
  FileSpreadsheet,
  FileText,
  Globe,
  LayoutDashboard,
  LogOut,
  Menu,
  Moon,
  PackageCheck,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  Settings,
  ShieldAlert,
  ShoppingCart,
  Store,
  Sun,
  Users,
  Warehouse,
  X,
} from "lucide-react";
import type { SessionUser } from "@/lib/contracts/api";
import { hasPermission, type PermissionKey } from "@/lib/contracts/rbac";
import { apiFetch } from "@/lib/api-client";
import { StatusBadge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/components/ui/cn";
import { useTheme } from "./ThemeProvider";

interface SessionContextValue {
  user: SessionUser;
  refreshUser: () => Promise<void>;
}

const SessionContext = React.createContext<SessionContextValue | null>(null);

export function useSession(): SessionContextValue {
  const ctx = React.useContext(SessionContext);
  if (!ctx) {
    throw new Error("useSession must be used inside a protected portal route.");
  }
  return ctx;
}

export interface NavItem {
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  permission: PermissionKey | null;
  section: "Overview" | "Procurement" | "Operations & Finance" | "Intelligence" | "Administration";
}

export const PORTAL_NAV_ITEMS: NavItem[] = [
  {
    label: "Platform",
    href: "/platform",
    icon: Globe,
    permission: "platform:manage",
    section: "Overview",
  },
  {
    label: "Dashboard",
    href: "/dashboard",
    icon: LayoutDashboard,
    permission: null,
    section: "Overview",
  },
  {
    label: "Requisitions",
    href: "/requisitions",
    icon: ClipboardList,
    permission: "requisitions:read",
    section: "Procurement",
  },
  {
    label: "Approvals",
    href: "/approvals",
    icon: CheckSquare,
    permission: "approvals:read",
    section: "Procurement",
  },
  {
    label: "Suppliers",
    href: "/suppliers",
    icon: Users,
    permission: "suppliers:read",
    section: "Procurement",
  },
  {
    label: "RFQs",
    href: "/rfqs",
    icon: FileSpreadsheet,
    permission: "rfqs:read",
    section: "Procurement",
  },
  {
    label: "Quotations",
    href: "/quotations",
    icon: FileText,
    permission: "quotations:read",
    section: "Procurement",
  },
  {
    label: "Purchase Orders",
    href: "/purchase-orders",
    icon: ShoppingCart,
    permission: "po:read",
    section: "Procurement",
  },
  {
    label: "Inventory & Warehouses",
    href: "/inventory",
    icon: Warehouse,
    permission: "inventory:read",
    section: "Operations & Finance",
  },
  {
    label: "GRNs",
    href: "/grns",
    icon: PackageCheck,
    permission: "grn:read",
    section: "Operations & Finance",
  },
  {
    label: "Invoices & 3-Way Match",
    href: "/invoices",
    icon: Receipt,
    permission: "invoices:read",
    section: "Operations & Finance",
  },
  {
    label: "Supplier Portal",
    href: "/supplier-portal",
    icon: Store,
    permission: "quotations:submit",
    section: "Operations & Finance",
  },
  {
    label: "Analytics",
    href: "/analytics",
    icon: BarChart3,
    permission: "analytics:read",
    section: "Intelligence",
  },
  {
    label: "AI Copilot",
    href: "/copilot",
    icon: Bot,
    permission: "copilot:query",
    section: "Intelligence",
  },
  {
    label: "Settings",
    href: "/settings",
    icon: Settings,
    permission: "settings:read",
    section: "Administration",
  },
  {
    label: "Audit Logs",
    href: "/audit-logs",
    icon: ShieldAlert,
    permission: "audit:read",
    section: "Administration",
  },
];

const SECTION_ORDER: NavItem["section"][] = [
  "Overview",
  "Procurement",
  "Operations & Finance",
  "Intelligence",
  "Administration",
];

const WORKFLOW_PREV_STEP: Record<string, { label: string; href: string; permission?: PermissionKey }> = {
  "/approvals": { label: "Requisitions", href: "/requisitions", permission: "requisitions:read" },
  "/rfqs": { label: "Approvals", href: "/approvals", permission: "approvals:read" },
  "/quotations": { label: "RFQs", href: "/rfqs", permission: "rfqs:read" },
  "/purchase-orders": { label: "Quotations", href: "/quotations", permission: "quotations:read" },
  "/grns": { label: "Purchase Orders", href: "/purchase-orders", permission: "po:read" },
  "/invoices": { label: "GRNs", href: "/grns", permission: "grn:read" },
};

const WORKFLOW_NEXT_STEP: Record<string, { label: string; href: string; permission?: PermissionKey }> = {
  "/requisitions": { label: "Approvals", href: "/approvals", permission: "approvals:read" },
  "/approvals": { label: "RFQs", href: "/rfqs", permission: "rfqs:read" },
  "/rfqs": { label: "Quotations", href: "/quotations", permission: "quotations:read" },
  "/quotations": { label: "Purchase Orders", href: "/purchase-orders", permission: "po:read" },
  "/purchase-orders": { label: "GRNs", href: "/grns", permission: "grn:read" },
  "/grns": { label: "Invoices", href: "/invoices", permission: "invoices:read" },
};

export interface AppShellProps {
  user: SessionUser;
  refreshUser: () => Promise<void>;
  children: React.ReactNode;
}

export function AppShell({ user, refreshUser, children }: AppShellProps) {
  const pathname = usePathname();
  const router = useRouter();
  const { theme, toggleTheme, mounted } = useTheme();
  const [mobileOpen, setMobileOpen] = React.useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = React.useState(false);
  const [loggingOut, setLoggingOut] = React.useState(false);

  const visibleItems = React.useMemo(
    () =>
      PORTAL_NAV_ITEMS.filter((item) => {
        if (item.permission === null) return true;
        if (item.permission === "platform:manage" && user.isSuperAdmin) return true;
        return hasPermission(user.role, item.permission);
      }),
    [user.role, user.isSuperAdmin]
  );

  const groupedItems = React.useMemo(() => {
    const groups = new Map<NavItem["section"], NavItem[]>();
    for (const section of SECTION_ORDER) {
      const items = visibleItems.filter((item) => item.section === section);
      if (items.length > 0) {
        groups.set(section, items);
      }
    }
    return Array.from(groups.entries());
  }, [visibleItems]);

  React.useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const currentNavItem = React.useMemo(
    () =>
      visibleItems.find(
        (item) =>
          pathname === item.href ||
          (item.href !== "/dashboard" && pathname.startsWith(`${item.href}/`))
      ) ?? null,
    [visibleItems, pathname]
  );

  const prevStep = React.useMemo(() => {
    const step = WORKFLOW_PREV_STEP[pathname];
    if (!step) return null;
    if (step.permission && !hasPermission(user.role, step.permission)) return null;
    return step;
  }, [pathname, user.role]);

  const nextStep = React.useMemo(() => {
    const step = WORKFLOW_NEXT_STEP[pathname];
    if (!step) return null;
    if (step.permission && !hasPermission(user.role, step.permission)) return null;
    return step;
  }, [pathname, user.role]);

  const isDashboardHome = pathname === "/dashboard" || pathname === "/platform";

  function handleGoBack() {
    if (typeof window !== "undefined" && window.history.length > 1) {
      router.back();
      return;
    }
    router.push(prevStep?.href ?? (user.isSuperAdmin ? "/platform" : "/dashboard"));
  }

  function handleScrollToTop() {
    if (typeof window !== "undefined") {
      window.scrollTo({ top: 0, behavior: "smooth" });
    }
  }

  async function handleLogout() {
    setLoggingOut(true);
    try {
      await apiFetch("/api/v1/auth/logout", { method: "POST" });
    } catch {
      // Proceed to login even if session already expired
    } finally {
      setLoggingOut(false);
      router.replace("/login");
    }
  }

  const sidebarContent = (
    <div className="flex h-full flex-col bg-[var(--sidebar-bg)]">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--border)] px-4">
        <Link
          href="/dashboard"
          className="flex items-center gap-2.5 text-sm font-semibold tracking-tight text-[var(--text)]"
        >
          <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-[var(--primary)] text-white shadow-xs">
            <FileCheck2 className="h-4 w-4" />
          </span>
          <span className="flex flex-col leading-none">
            <span>ProcureFlow AI</span>
            <span className="mt-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-subtle)]">
              Enterprise Suite
            </span>
          </span>
        </Link>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation menu"
          className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] lg:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <nav
        aria-label="Primary Navigation"
        className="min-h-0 flex-1 overflow-y-auto px-3 py-4 space-y-5"
      >
        {groupedItems.map(([section, items]) => (
          <div key={section} className="space-y-1">
            <p className="px-2.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-subtle)]">
              {section}
            </p>
            <ul className="space-y-0.5">
              {items.map((item) => {
                const Icon = item.icon;
                const isActive =
                  pathname === item.href ||
                  (item.href !== "/dashboard" && pathname.startsWith(`${item.href}/`));
                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      className={cn(
                        "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-sm font-medium transition-colors",
                        isActive
                          ? "bg-[var(--primary-soft)] text-[var(--primary)]"
                          : "text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                      )}
                    >
                      <Icon
                        className={cn(
                          "h-4 w-4 shrink-0",
                          isActive ? "text-[var(--primary)]" : "text-[var(--text-subtle)]"
                        )}
                      />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="shrink-0 border-t border-[var(--border)] p-3">
        <div className="rounded-lg bg-[var(--surface-muted)]/70 px-3 py-2.5">
          <p className="truncate text-xs font-semibold text-[var(--text)]">{user.fullName}</p>
          <p className="truncate text-[11px] text-[var(--text-muted)]">{user.email}</p>
        </div>
      </div>
    </div>
  );

  return (
    <SessionContext.Provider value={{ user, refreshUser }}>
      <div className="flex min-h-screen bg-[var(--bg)] text-[var(--text)]">
        {/* Desktop & Tablet Sidebar */}
        {!sidebarCollapsed ? (
          <aside className="hidden w-56 shrink-0 border-r border-[var(--border)] md:block xl:w-64">
            <div className="sticky top-0 flex h-screen flex-col overflow-hidden">
              {sidebarContent}
            </div>
          </aside>
        ) : null}

        {/* Mobile Drawer */}
        {mobileOpen ? (
          <div className="fixed inset-0 z-50 flex md:hidden" role="dialog" aria-modal="true">
            <div
              className="fixed inset-0 bg-slate-950/50 backdrop-blur-[1px]"
              onClick={() => setMobileOpen(false)}
              aria-hidden="true"
            />
            <aside className="relative z-10 h-full w-72 max-w-[85vw] border-r border-[var(--border)] shadow-xl">
              {sidebarContent}
            </aside>
          </div>
        ) : null}

        {/* Main Content Column */}
        <div className="flex min-w-0 flex-1 flex-col">
          <header className="sticky top-0 z-30 flex h-14 shrink-0 items-center justify-between gap-3 border-b border-[var(--border)] bg-[var(--header-bg)] px-4 backdrop-blur-md sm:px-6">
            <div className="flex min-w-0 items-center gap-2 sm:gap-3">
              <button
                type="button"
                onClick={() => setMobileOpen(true)}
                aria-label="Open navigation menu"
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] md:hidden"
              >
                <Menu className="h-4 w-4" />
              </button>

              <button
                type="button"
                onClick={() => setSidebarCollapsed((prev) => !prev)}
                aria-label={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
                title={sidebarCollapsed ? "Show sidebar" : "Hide sidebar"}
                className="hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] md:inline-flex"
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="h-4 w-4" />
                ) : (
                  <PanelLeftClose className="h-4 w-4" />
                )}
              </button>

              {!isDashboardHome ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={handleGoBack}
                  leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
                  title="Go back one step"
                >
                  Back
                </Button>
              ) : null}

              <div className="flex min-w-0 items-center gap-2">
                <Building2
                  className="hidden h-4 w-4 shrink-0 text-[var(--text-subtle)] sm:block"
                  aria-hidden="true"
                />
                <span className="truncate text-sm font-semibold text-[var(--text)]">
                  {user.tenantName}
                </span>
                <span className="hidden rounded-md border border-[var(--border)] bg-[var(--surface-muted)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--text-muted)] md:inline-block">
                  {user.tenantSlug}
                </span>
              </div>
            </div>

            <div className="flex shrink-0 items-center gap-2 sm:gap-3">
              <StatusBadge role={user.role} />

              <Button
                variant="outline"
                size="sm"
                onClick={toggleTheme}
                aria-label={
                  mounted && theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
                }
                title={
                  mounted && theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
                }
                className="px-2"
              >
                {mounted && theme === "dark" ? (
                  <Sun className="h-4 w-4 text-amber-400" />
                ) : (
                  <Moon className="h-4 w-4" />
                )}
              </Button>

              <Button
                variant="ghost"
                size="sm"
                loading={loggingOut}
                onClick={handleLogout}
                leftIcon={<LogOut className="h-3.5 w-3.5" />}
              >
                <span className="hidden sm:inline">Logout</span>
              </Button>
            </div>
          </header>

          <main className="mx-auto w-full max-w-7xl flex-1 px-4 py-5 sm:px-6">
            {!isDashboardHome ? (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-2 text-xs">
                <div className="flex flex-wrap items-center gap-1.5 text-[var(--text-muted)]">
                  <button
                    type="button"
                    onClick={handleGoBack}
                    className="inline-flex items-center gap-1 rounded-md px-2 py-1 font-medium text-[var(--text)] hover:bg-[var(--surface-muted)]"
                  >
                    <ArrowLeft className="h-3.5 w-3.5" />
                    <span>Back One Step</span>
                  </button>
                  <span className="text-[var(--border-strong)]">|</span>
                  <Link href="/dashboard" className="hover:text-[var(--primary)]">
                    Dashboard
                  </Link>
                  {currentNavItem ? (
                    <>
                      <ChevronRight className="h-3.5 w-3.5 text-[var(--text-subtle)]" />
                      <span>{currentNavItem.section}</span>
                      <ChevronRight className="h-3.5 w-3.5 text-[var(--text-subtle)]" />
                      <span className="font-semibold text-[var(--text)]">
                        {currentNavItem.label}
                      </span>
                    </>
                  ) : null}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {prevStep ? (
                    <Link
                      href={prevStep.href}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--surface-muted)]/60 px-2.5 py-1 font-medium text-[var(--text-muted)] hover:text-[var(--text)]"
                    >
                      <ArrowLeft className="h-3 w-3" />
                      <span>Prev: {prevStep.label}</span>
                    </Link>
                  ) : null}
                  {nextStep ? (
                    <Link
                      href={nextStep.href}
                      className="inline-flex items-center gap-1 rounded-md border border-[var(--border)] bg-[var(--primary-soft)] px-2.5 py-1 font-medium text-[var(--primary)] hover:opacity-90"
                    >
                      <span>Next: {nextStep.label}</span>
                      <ArrowRight className="h-3 w-3" />
                    </Link>
                  ) : null}
                </div>
              </div>
            ) : null}

            {children}
          </main>

          {/* Bottom Navigation & Quick-Step Dock */}
          <footer className="border-t border-[var(--border)] bg-[var(--surface)]/95 px-4 py-3 backdrop-blur-sm sm:px-6">
            <div className="mx-auto flex w-full max-w-7xl flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-2">
                {!isDashboardHome ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={handleGoBack}
                    leftIcon={<ArrowLeft className="h-3.5 w-3.5" />}
                  >
                    Back One Step
                  </Button>
                ) : null}
                <Link href={user.isSuperAdmin ? "/platform" : "/dashboard"}>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    leftIcon={<LayoutDashboard className="h-3.5 w-3.5" />}
                  >
                    {user.isSuperAdmin ? "Platform Home" : "Dashboard"}
                  </Button>
                </Link>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={handleScrollToTop}
                  leftIcon={<ArrowUp className="h-3.5 w-3.5" />}
                >
                  Top
                </Button>
              </div>

              <nav
                aria-label="Bottom Quick Navigation"
                className="flex items-center gap-1.5 overflow-x-auto pb-1 lg:pb-0"
              >
                {visibleItems.map((item) => {
                  const Icon = item.icon;
                  const isActive =
                    pathname === item.href ||
                    (item.href !== "/dashboard" && pathname.startsWith(`${item.href}/`));
                  return (
                    <Link
                      key={`bottom-${item.href}`}
                      href={item.href}
                      className={cn(
                        "inline-flex shrink-0 items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                        isActive
                          ? "border-[var(--primary)] bg-[var(--primary-soft)] text-[var(--primary)]"
                          : "border-[var(--border)] bg-[var(--bg)] text-[var(--text-muted)] hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                      )}
                    >
                      <Icon className="h-3.5 w-3.5 shrink-0" />
                      <span>{item.label}</span>
                    </Link>
                  );
                })}
              </nav>
            </div>
          </footer>
        </div>
      </div>
    </SessionContext.Provider>
  );
}
