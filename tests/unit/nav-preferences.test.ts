import { describe, expect, it } from "vitest";
import {
  getDefaultNavPreferences,
  getNavPrefsStorageKey,
  mergeWithRoleItems,
  type RoleNavItemMeta,
} from "@/components/layout/NavigationSettingsModal";

const DummyIcon = () => null;

const SUPPLIER_ITEMS: RoleNavItemMeta[] = [
  { label: "Dashboard", href: "/dashboard", section: "Overview", icon: DummyIcon },
  { label: "RFQs", href: "/rfqs", section: "Procurement", icon: DummyIcon },
  { label: "Quotations", href: "/quotations", section: "Procurement", icon: DummyIcon },
  { label: "Supplier Portal", href: "/supplier-portal", section: "Operations & Finance", icon: DummyIcon },
];

describe("Navigation preferences & RBAC filtering", () => {
  it("builds isolated per-tenant, per-user, per-role storage keys", () => {
    expect(getNavPrefsStorageKey("t1", "u1", "SUPPLIER")).toBe(
      "procureflow-nav-prefs:t1:u1:SUPPLIER"
    );
  });

  it("strips unauthorized routes, preserves home visibility, and appends newly permitted modules", () => {
    const merged = mergeWithRoleItems(
      {
        layoutMode: "compact",
        hiddenHrefs: ["/dashboard", "/rfqs", "/platform"],
        pinnedHrefs: ["/supplier-portal", "/audit-logs"],
        orderHrefs: ["/quotations", "/audit-logs", "/dashboard"],
      },
      SUPPLIER_ITEMS
    );

    expect(merged.layoutMode).toBe("compact");
    expect(merged.hiddenHrefs).toEqual(["/rfqs"]);
    expect(merged.pinnedHrefs).toEqual(["/supplier-portal"]);
    expect(merged.orderHrefs).toEqual([
      "/quotations",
      "/dashboard",
      "/rfqs",
      "/supplier-portal",
    ]);
  });

  it("falls back to sidebar_and_dock on invalid layoutMode", () => {
    const defaults = getDefaultNavPreferences(SUPPLIER_ITEMS);
    expect(defaults.layoutMode).toBe("sidebar_and_dock");

    const merged = mergeWithRoleItems(
      { layoutMode: "unknown" as never },
      SUPPLIER_ITEMS
    );
    expect(merged.layoutMode).toBe("sidebar_and_dock");
  });
});
