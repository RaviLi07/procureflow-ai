import { describe, expect, it } from "vitest";
import {
  getDefaultNavPreferences,
  getNavPrefsStorageKey,
  mergeWithRoleItems,
  type RoleNavItemMeta,
} from "@/components/layout/NavigationSettingsModal";
import { isRouteVisibleForRole } from "@/lib/contracts/navigation";

const DummyIcon = () => null;

const SUPPLIER_ITEMS: RoleNavItemMeta[] = [
  { label: "Dashboard", href: "/dashboard", section: "Overview", icon: DummyIcon },
  { label: "Supplier Portal", href: "/supplier-portal", section: "Operations & Finance", icon: DummyIcon },
];

describe("Navigation preferences & role-focused RBAC routing", () => {
  it("builds isolated per-tenant, per-user, per-role storage keys", () => {
    expect(getNavPrefsStorageKey("t1", "u1", "SUPPLIER")).toBe(
      "procureflow-nav-prefs-v2:t1:u1:SUPPLIER"
    );
  });

  it("strips unauthorized routes, preserves home visibility, and appends newly permitted modules", () => {
    const merged = mergeWithRoleItems(
      {
        layoutMode: "compact",
        hiddenHrefs: ["/dashboard", "/supplier-portal", "/platform"],
        pinnedHrefs: ["/supplier-portal", "/audit-logs"],
        orderHrefs: ["/supplier-portal", "/suppliers", "/dashboard"],
      },
      SUPPLIER_ITEMS
    );

    expect(merged.layoutMode).toBe("compact");
    expect(merged.hiddenHrefs).toEqual(["/supplier-portal"]);
    expect(merged.pinnedHrefs).toEqual([]);
    expect(merged.orderHrefs).toEqual(["/supplier-portal", "/dashboard"]);
  });

  it("defaults to sidebar layout mode and falls back cleanly on invalid layoutMode", () => {
    const defaults = getDefaultNavPreferences(SUPPLIER_ITEMS);
    expect(defaults.layoutMode).toBe("sidebar");

    const merged = mergeWithRoleItems(
      { layoutMode: "unknown" as never },
      SUPPLIER_ITEMS
    );
    expect(merged.layoutMode).toBe("sidebar");
  });

  it("restricts SUPPLIER strictly to /dashboard and /supplier-portal (blocks /suppliers directory)", () => {
    expect(isRouteVisibleForRole("SUPPLIER", "/dashboard", null)).toBe(true);
    expect(isRouteVisibleForRole("SUPPLIER", "/supplier-portal", "quotations:submit")).toBe(true);
    expect(isRouteVisibleForRole("SUPPLIER", "/suppliers", "suppliers:read")).toBe(false);
    expect(isRouteVisibleForRole("SUPPLIER", "/rfqs", "rfqs:read")).toBe(false);
    expect(isRouteVisibleForRole("SUPPLIER", "/analytics", "analytics:read")).toBe(false);
    expect(isRouteVisibleForRole("SUPPLIER", "/settings", "settings:read")).toBe(false);
  });

  it("shows only role-relevant sections for Purchase Executive, Warehouse, and Finance", () => {
    expect(isRouteVisibleForRole("PURCHASE_EXECUTIVE", "/requisitions", "requisitions:read")).toBe(true);
    expect(isRouteVisibleForRole("PURCHASE_EXECUTIVE", "/suppliers", "suppliers:read")).toBe(true);
    expect(isRouteVisibleForRole("PURCHASE_EXECUTIVE", "/invoices", "invoices:read")).toBe(false);
    expect(isRouteVisibleForRole("PURCHASE_EXECUTIVE", "/settings", "settings:read")).toBe(false);

    expect(isRouteVisibleForRole("WAREHOUSE_MANAGER", "/inventory", "inventory:read")).toBe(true);
    expect(isRouteVisibleForRole("WAREHOUSE_MANAGER", "/grns", "grn:read")).toBe(true);
    expect(isRouteVisibleForRole("WAREHOUSE_MANAGER", "/suppliers", "suppliers:read")).toBe(false);

    expect(isRouteVisibleForRole("FINANCE_EXECUTIVE", "/invoices", "invoices:read")).toBe(true);
    expect(isRouteVisibleForRole("FINANCE_EXECUTIVE", "/approvals", "approvals:read")).toBe(true);
    expect(isRouteVisibleForRole("FINANCE_EXECUTIVE", "/rfqs", "rfqs:read")).toBe(false);
  });
});
