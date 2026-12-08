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
  Pencil,
  Pin,
  Receipt,
  Settings,
  Settings2,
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
import {
  getDefaultNavPreferences,
  getNavPrefsStorageKey,
  mergeWithRoleItems,
  NavigationSettingsModal,
  type NavPreferences,
} from "./NavigationSettingsModal";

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
  const [navSettingsOpen, setNavSettingsOpen] = React.useState(false);
  const [loggingOut, setLoggingOut] = React.useState(false);

  const roleItems = React.useMemo(
    () =>
      PORTAL_NAV_ITEMS.filter((item) => {
        if (item.permission === null) return true;
        if (item.permission === "platform:manage" && user.isSuperAdmin) return true;
        return hasPermission(user.role, item.permission);
      }),
    [user.role, user.isSuperAdmin]
  );

  const storageKey = React.useMemo(
    () => getNavPrefsStorageKey(user.tenantId, user.userId, user.role),
    [user.tenantId, user.userId, user.role]
  );

  const [navPrefs, setNavPrefs] = React.useState<NavPreferences>(() =>
    getDefaultNavPreferences(roleItems)
  );

  React.useEffect(() => {
    if (typeof window === "undefined") return;
    try {
      const raw = window.localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<NavPreferences>;
        setNavPrefs(mergeWithRoleItems(parsed, roleItems));
        return;
      }
    } catch {
      // Ignore malformed localStorage
    }
    setNavPrefs(getDefaultNavPreferences(roleItems));
  }, [storageKey, roleItems]);

  const updateNavPrefs = React.useCallback(
    (next: NavPreferences) => {
      const merged = mergeWithRoleItems(next, roleItems);
      setNavPrefs(merged);
      if (typeof window !== "undefined") {
        try {
          window.localStorage.setItem(storageKey, JSON.stringify(merged));
        } catch {
          // Ignore storage quota errors
        }
      }
    },
    [roleItems, storageKey]
  );

  const resetNavPrefs = React.useCallback(() => {
    const defaults = getDefaultNavPreferences(roleItems);
    setNavPrefs(defaults);
    if (typeof window !== "undefined") {
      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // Ignore storage errors
      }
    }
  }, [roleItems, storageKey]);

  // Visible ordered items honoring user's Hide + Reorder + Pin preferences
  const orderedRoleItems = React.useMemo(() => {
    const map = new Map(roleItems.map((item) => [item.href, item]));
    const list: NavItem[] = [];
    for (const href of navPrefs.orderHrefs) {
      const found = map.get(href);
      if (found) list.push(found);
    }
    return list;
  }, [roleItems, navPrefs.orderHrefs]);

  const visibleItems = React.useMemo(() => {
    const hiddenSet = new Set(navPrefs.hiddenHrefs);
    const shown = orderedRoleItems.filter((item) => !hiddenSet.has(item.href));
    const pinnedSet = new Set(navPrefs.pinnedHrefs);
    const pinned = shown.filter((item) => pinnedSet.has(item.href));
    const unpinned = shown.filter((item) => !pinnedSet.has(item.href));
    return [...pinned, ...unpinned];
  }, [orderedRoleItems, navPrefs.hiddenHrefs, navPrefs.pinnedHrefs]);

  const groupedItems = React.useMemo(() => {
    const hiddenSet = new Set(navPrefs.hiddenHrefs);
    const pinnedSet = new Set(navPrefs.pinnedHrefs);
    const shown = orderedRoleItems.filter((item) => !hiddenSet.has(item.href));

    const groups: Array<[string, NavItem[]]> = [];
    const pinnedItems = shown.filter((item) => pinnedSet.has(item.href));
    if (pinnedItems.length > 0) {
      groups.push(["Pinned", pinnedItems]);
    }
    for (const section of SECTION_ORDER) {
      const items = shown.filter(
        (item) => item.section === section && !pinnedSet.has(item.href)
      );
      if (items.length > 0) {
        groups.push([section, items]);
      }
    }
    return groups;
  }, [orderedRoleItems, navPrefs.hiddenHrefs, navPrefs.pinnedHrefs]);

  const showDesktopSidebar = navPrefs.layoutMode !== "bottom";
  const isCompactRail = navPrefs.layoutMode === "compact";
  const showBottomDock =
    navPrefs.layoutMode === "bottom" || navPrefs.layoutMode === "sidebar_and_dock";

  React.useEffect(() => {
    setMobileOpen(false);
  }, [pathname]);

  const currentNavItem = React.useMemo(
    () =>
      roleItems.find(
        (item) =>
          pathname === item.href ||
          (item.href !== "/dashboard" && pathname.startsWith(`${item.href}/`))
      ) ?? null,
    [roleItems, pathname]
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

  const renderSidebarContent = (compact: boolean) => (
    <div className="flex h-full flex-col bg-[var(--sidebar-bg)]">
      <div
        className={cn(
          "flex h-14 shrink-0 items-center border-b border-[var(--border)]",
          compact ? "justify-center px-2" : "justify-between px-4"
        )}
      >
        <Link
          href="/dashboard"
          title="ProcureFlow AI"
          className="flex items-center gap-2.5 text-sm font-semibold tracking-tight text-[var(--text)]"
        >
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--primary)] text-white shadow-xs">
            <FileCheck2 className="h-4 w-4" />
          </span>
          {!compact ? (
            <span className="flex flex-col leading-none">
              <span>ProcureFlow AI</span>
              <span className="mt-0.5 text-[10px] font-medium uppercase tracking-wider text-[var(--text-subtle)]">
                Enterprise Suite
              </span>
            </span>
          ) : null}
        </Link>
        {!compact ? (
          <button
            type="button"
            onClick={() => setMobileOpen(false)}
            aria-label="Close navigation menu"
            className="rounded-lg p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] md:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      <nav
        aria-label="Primary Navigation"
        className={cn(
          "min-h-0 flex-1 overflow-y-auto py-4",
          compact ? "space-y-3 px-2" : "space-y-5 px-3"
        )}
      >
        {groupedItems.map(([section, items]) => (
          <div key={section} className="space-y-1">
            {!compact ? (
              <div className="flex items-center justify-between px-2.5">
                <p className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-subtle)]">
                  {section === "Pinned" ? <Pin className="h-3 w-3 text-[var(--primary)]" /> : null}
                  <span>{section}</span>
                </p>
                <button
                  type="button"
                  onClick={() => setNavSettingsOpen(true)}
                  aria-label={`Customize ${section} navigation`}
                  title="Customize navigation & workspace preferences"
                  className="rounded p-0.5 text-[var(--text-subtle)] transition-colors hover:bg-[var(--surface-muted)] hover:text-[var(--text)]"
                >
                  <Pencil className="h-3 w-3" />
                </button>
              </div>
            ) : null}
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
                      title={item.label}
                      className={cn(
                        "flex items-center rounded-lg py-2 text-sm font-medium transition-colors",
                        compact ? "justify-center px-2" : "gap-2.5 px-2.5",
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
                      {!compact ? <span className="truncate">{item.label}</span> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Sidebar Footer: Navigation Settings directly above user profile card */}
      <div className="shrink-0 space-y-2 border-t border-[var(--border)] p-3">
        <button
          type="button"
          onClick={() => setNavSettingsOpen(true)}
          title="Navigation Settings"
          aria-label="Open Navigation Settings"
          className={cn(
            "flex w-full items-center rounded-lg border border-[var(--border)] bg-[var(--surface)] py-2 text-xs font-medium text-[var(--text)] transition-colors hover:bg-[var(--surface-muted)]",
            compact ? "justify-center px-2" : "gap-2 px-3"
          )}
        >
          <Settings2 className="h-3.5 w-3.5 shrink-0 text-[var(--primary)]" />
          {!compact ? <span className="truncate">Navigation Settings</span> : null}
        </button>

        {!compact ? (
          <div className="rounded-lg bg-[var(--surface-muted)]/70 px-3 py-2.5">
            <p className="truncate text-xs font-semibold text-[var(--text)]">{user.fullName}</p>
            <p className="truncate text-[11px] text-[var(--text-muted)]">{user.email}</p>
          </div>
        ) : (
          <div
            title={`${user.fullName} (${user.email})`}
            className="flex h-9 w-full items-center justify-center rounded-lg bg-[var(--surface-muted)]/70 text-xs font-semibold text-[var(--text)]"
          >
            {user.fullName
              .split(" ")
              .map((p) => p[0])
              .join("")
              .slice(0, 2)
              .toUpperCase()}
          </div>
        )}
      </div>
    </div>
  );

  return (
    <SessionContext.Provider value={{ user, refreshUser }}>
      <div className="flex min-h-screen bg-[var(--bg)] text-[var(--text)]">
        {/* Desktop & Tablet Sidebar */}
        {showDesktopSidebar ? (
          <aside
            className={cn(
              "hidden shrink-0 border-r border-[var(--border)] transition-[width] duration-150 md:block",
              isCompactRail ? "w-16" : "w-56 xl:w-64"
            )}
          >
            <div className="sticky top-0 flex h-screen flex-col overflow-hidden">
              {renderSidebarContent(isCompactRail)}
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
              {renderSidebarContent(false)}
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
                onClick={() =>
                  updateNavPrefs({
                    ...navPrefs,
                    layoutMode:
                      navPrefs.layoutMode === "bottom"
                        ? "sidebar_and_dock"
                        : navPrefs.layoutMode === "compact"
                          ? "sidebar_and_dock"
                          : "compact",
                  })
                }
                aria-label={
                  navPrefs.layoutMode === "bottom"
                    ? "Show sidebar"
                    : isCompactRail
                      ? "Expand sidebar"
                      : "Switch to compact icon rail"
                }
                title={
                  navPrefs.layoutMode === "bottom"
                    ? "Show sidebar"
                    : isCompactRail
                      ? "Expand sidebar"
                      : "Switch to compact icon rail"
                }
                className="hidden rounded-lg border border-[var(--border)] bg-[var(--surface)] p-1.5 text-[var(--text-muted)] hover:bg-[var(--surface-muted)] md:inline-flex"
              >
                {showDesktopSidebar && !isCompactRail ? (
                  <PanelLeftClose className="h-4 w-4" />
                ) : (
                  <PanelLeftOpen className="h-4 w-4" />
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
          {showBottomDock ? (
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
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => setNavSettingsOpen(true)}
                    leftIcon={<Pencil className="h-3 w-3" />}
                    title="Customize navigation layout and modules"
                  >
                    Customize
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
          ) : null}
        </div>
      </div>

      <NavigationSettingsModal
        open={navSettingsOpen}
        onClose={() => setNavSettingsOpen(false)}
        role={user.role}
        roleItems={roleItems}
        prefs={navPrefs}
        onChange={updateNavPrefs}
        onReset={resetNavPrefs}
      />
    </SessionContext.Provider>
  );
}
