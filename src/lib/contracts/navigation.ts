import type { RoleKey } from "./enums";
import { hasPermission, type PermissionKey } from "./rbac";

/**
 * Focused module routes visible per role in navigation and dashboard shortcuts.
 * Keeps each persona uncluttered and prevents external suppliers from accessing
 * internal company directories or administrative workspaces.
 */
export const ROLE_VISIBLE_ROUTES: Record<RoleKey, readonly string[]> = {
  SUPER_ADMIN: ["/platform", "/dashboard", "/audit-logs"],
  COMPANY_ADMIN: [
    "/dashboard",
    "/requisitions",
    "/approvals",
    "/suppliers",
    "/rfqs",
    "/quotations",
    "/purchase-orders",
    "/inventory",
    "/grns",
    "/invoices",
    "/analytics",
    "/copilot",
    "/settings",
    "/audit-logs",
  ],
  PROCUREMENT_MANAGER: [
    "/dashboard",
    "/requisitions",
    "/approvals",
    "/suppliers",
    "/rfqs",
    "/quotations",
    "/purchase-orders",
    "/inventory",
    "/grns",
    "/invoices",
    "/analytics",
    "/copilot",
    "/audit-logs",
  ],
  PURCHASE_EXECUTIVE: [
    "/dashboard",
    "/requisitions",
    "/suppliers",
    "/rfqs",
    "/quotations",
    "/purchase-orders",
    "/copilot",
  ],
  DEPARTMENT_MANAGER: [
    "/dashboard",
    "/requisitions",
    "/approvals",
    "/purchase-orders",
    "/analytics",
    "/copilot",
  ],
  WAREHOUSE_MANAGER: [
    "/dashboard",
    "/inventory",
    "/grns",
    "/purchase-orders",
    "/analytics",
    "/copilot",
  ],
  FINANCE_EXECUTIVE: [
    "/dashboard",
    "/invoices",
    "/approvals",
    "/purchase-orders",
    "/grns",
    "/analytics",
    "/copilot",
    "/audit-logs",
  ],
  MANAGEMENT: [
    "/dashboard",
    "/analytics",
    "/copilot",
    "/requisitions",
    "/purchase-orders",
    "/suppliers",
    "/invoices",
    "/audit-logs",
    "/settings",
  ],
  SUPPLIER: ["/dashboard", "/supplier-portal"],
};

export function isRouteVisibleForRole(
  role: RoleKey,
  href: string,
  permission: PermissionKey | null,
  isSuperAdmin = false
): boolean {
  const allowedRoutes = ROLE_VISIBLE_ROUTES[role] ?? ["/dashboard"];
  if (!allowedRoutes.includes(href)) {
    return false;
  }
  if (permission === null) return true;
  if (permission === "platform:manage" && isSuperAdmin) return true;
  return hasPermission(role, permission);
}
