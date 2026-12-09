import * as React from "react";
import { ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import { getRoleLabel } from "@/lib/contracts/rbac";
import { cn } from "./cn";

export type BadgeVariant = "neutral" | "info" | "success" | "warning" | "danger" | "purple";

const badgeVariants: Record<BadgeVariant, string> = {
  neutral:
    "bg-slate-100 text-slate-700 border-slate-200 dark:bg-slate-800/80 dark:text-slate-300 dark:border-slate-700",
  info:
    "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800/70",
  success:
    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800/70",
  warning:
    "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800/70",
  danger:
    "bg-red-50 text-red-700 border-red-200 dark:bg-red-950/60 dark:text-red-300 dark:border-red-800/70",
  purple:
    "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800/70",
};

export interface BadgeProps extends React.HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
}

export function Badge({ className, variant = "neutral", ...props }: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium leading-tight whitespace-nowrap",
        badgeVariants[variant],
        className
      )}
      {...props}
    />
  );
}

const STATUS_VARIANT_MAP: Record<string, BadgeVariant> = {
  // General / Account / Tenant statuses
  ACTIVE: "success",
  VERIFIED: "success",
  INVITED: "info",
  INACTIVE: "neutral",
  SUSPENDED: "danger",
  PENDING: "warning",

  // Workflow Draft / Submitted / Pending
  DRAFT: "neutral",
  SUBMITTED: "info",
  UPLOADED: "info",
  EXTRACTED: "info",
  PUBLISHED: "info",
  EVALUATION: "purple",
  SHORTLISTED: "purple",
  PENDING_APPROVAL: "warning",
  REVISION_REQUESTED: "warning",
  PARTIALLY_RECEIVED: "warning",
  DISCREPANCY_FLAGGED: "danger",
  SKIPPED: "neutral",

  // Approved / Issued / Completed / Paid
  APPROVED: "success",
  AWARDED: "success",
  ISSUED: "info",
  ACKNOWLEDGED: "purple",
  RECEIVED: "success",
  POSTED: "success",
  MATCHED: "success",
  FINANCE_APPROVED: "success",
  HANDED_OFF: "purple",
  PAID: "success",
  SCHEDULED: "info",
  CLOSED: "neutral",
  RFQ_CREATED: "purple",
  PO_ISSUED: "success",

  // Negative / Rejected / Cancelled
  REJECTED: "danger",
  CANCELLED: "danger",
  UNPAID: "warning",
};

const ROLE_VARIANT_MAP: Record<RoleKey, BadgeVariant> = {
  SUPER_ADMIN: "purple",
  COMPANY_ADMIN: "info",
  PROCUREMENT_MANAGER: "info",
  PURCHASE_EXECUTIVE: "neutral",
  DEPARTMENT_MANAGER: "warning",
  WAREHOUSE_MANAGER: "neutral",
  FINANCE_EXECUTIVE: "success",
  MANAGEMENT: "purple",
  SUPPLIER: "warning",
};

const UPPERCASE_STATUS_ACRONYMS = new Set([
  "PO",
  "RFQ",
  "GRN",
  "ERP",
  "KYC",
  "GST",
  "GSTIN",
  "PAN",
  "IT",
  "OTD",
  "QA",
]);

function formatStatusLabel(value: string): string {
  return value
    .replace(/_/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => {
      const upper = word.toUpperCase();
      if (UPPERCASE_STATUS_ACRONYMS.has(upper)) {
        return upper;
      }
      return upper.charAt(0) + upper.slice(1).toLowerCase();
    })
    .join(" ");
}

export interface StatusBadgeProps extends Omit<BadgeProps, "variant" | "role"> {
  status?: string | null;
  role?: RoleKey | string | null;
  label?: string;
}

export function StatusBadge({ status, role, label, className, ...props }: StatusBadgeProps) {
  if (role) {
    const normalizedRole = role.toUpperCase() as RoleKey;
    const isKnownRole = (ROLE_KEYS as readonly string[]).includes(normalizedRole);
    const variant = isKnownRole ? ROLE_VARIANT_MAP[normalizedRole] : "neutral";
    const text = label ?? (isKnownRole ? getRoleLabel(normalizedRole) : formatStatusLabel(role));
    return (
      <Badge variant={variant} className={className} {...props}>
        {text}
      </Badge>
    );
  }

  const key = (status ?? "UNKNOWN").toUpperCase();
  const variant = STATUS_VARIANT_MAP[key] ?? "neutral";
  const text = label ?? formatStatusLabel(key);

  return (
    <Badge variant={variant} className={className} {...props}>
      {text}
    </Badge>
  );
}
