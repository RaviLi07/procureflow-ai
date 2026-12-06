export const ROLE_KEYS = [
  "SUPER_ADMIN",
  "COMPANY_ADMIN",
  "PROCUREMENT_MANAGER",
  "PURCHASE_EXECUTIVE",
  "DEPARTMENT_MANAGER",
  "WAREHOUSE_MANAGER",
  "FINANCE_EXECUTIVE",
  "MANAGEMENT",
  "SUPPLIER",
] as const;

export type RoleKey = (typeof ROLE_KEYS)[number];

export const REQUISITION_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "PENDING_APPROVAL",
  "APPROVED",
  "REJECTED",
  "REVISION_REQUESTED",
  "RFQ_CREATED",
  "PO_ISSUED",
  "CLOSED",
] as const;
export type RequisitionStatus = (typeof REQUISITION_STATUSES)[number];

export const APPROVAL_STEP_STATUSES = [
  "PENDING",
  "APPROVED",
  "REJECTED",
  "REVISION_REQUESTED",
  "SKIPPED",
] as const;
export type ApprovalStepStatus = (typeof APPROVAL_STEP_STATUSES)[number];

export const RFQ_STATUSES = [
  "DRAFT",
  "PUBLISHED",
  "EVALUATION",
  "AWARDED",
  "CLOSED",
  "CANCELLED",
] as const;
export type RfqStatus = (typeof RFQ_STATUSES)[number];

export const QUOTATION_STATUSES = [
  "DRAFT",
  "SUBMITTED",
  "SHORTLISTED",
  "AWARDED",
  "REJECTED",
] as const;
export type QuotationStatus = (typeof QUOTATION_STATUSES)[number];

export const PO_STATUSES = [
  "DRAFT",
  "PENDING_APPROVAL",
  "APPROVED",
  "ISSUED",
  "ACKNOWLEDGED",
  "PARTIALLY_RECEIVED",
  "RECEIVED",
  "CLOSED",
  "CANCELLED",
] as const;
export type PoStatus = (typeof PO_STATUSES)[number];

export const GRN_STATUSES = ["DRAFT", "POSTED", "CANCELLED"] as const;
export type GrnStatus = (typeof GRN_STATUSES)[number];

export const STOCK_MOVEMENT_TYPES = [
  "GRN_RECEIPT",
  "TRANSFER_OUT",
  "TRANSFER_IN",
  "ADJUSTMENT_IN",
  "ADJUSTMENT_OUT",
  "ISSUE",
] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const INVOICE_STATUSES = [
  "UPLOADED",
  "EXTRACTED",
  "MATCHED",
  "DISCREPANCY_FLAGGED",
  "FINANCE_APPROVED",
  "REJECTED",
  "HANDED_OFF",
] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const PAYMENT_STATUSES = [
  "UNPAID",
  "SCHEDULED",
  "HANDED_OFF",
  "PAID",
] as const;
export type PaymentStatus = (typeof PAYMENT_STATUSES)[number];

export const SUPPLIER_VERIFICATION_STATUSES = [
  "PENDING",
  "VERIFIED",
  "REJECTED",
  "SUSPENDED",
] as const;
export type SupplierVerificationStatus = (typeof SUPPLIER_VERIFICATION_STATUSES)[number];

export const ERROR_CODES = {
  UNAUTHORIZED: "UNAUTHORIZED",
  SESSION_EXPIRED: "SESSION_EXPIRED",
  FORBIDDEN: "FORBIDDEN",
  FORBIDDEN_TENANT_ACCESS: "FORBIDDEN_TENANT_ACCESS",
  FORBIDDEN_RESOURCE_SCOPE: "FORBIDDEN_RESOURCE_SCOPE",
  VALIDATION_ERROR: "VALIDATION_ERROR",
  INVALID_STATE_TRANSITION: "INVALID_STATE_TRANSITION",
  NOT_FOUND: "NOT_FOUND",
  DUPLICATE_DOCUMENT: "DUPLICATE_DOCUMENT",
  BUDGET_EXCEEDED: "BUDGET_EXCEEDED",
  THREE_WAY_MATCH_DISCREPANCY: "THREE_WAY_MATCH_DISCREPANCY",
  INSUFFICIENT_STOCK: "INSUFFICIENT_STOCK",
  RATE_LIMITED: "RATE_LIMITED",
  INTERNAL_ERROR: "INTERNAL_ERROR",
} as const;

export type ErrorCode = (typeof ERROR_CODES)[keyof typeof ERROR_CODES];
