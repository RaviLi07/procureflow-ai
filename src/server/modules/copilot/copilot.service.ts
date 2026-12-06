import { and, desc, eq, gte, inArray, sql, type SQL } from "drizzle-orm";
import Decimal from "decimal.js";
import type { SessionUser } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { hasPermission, type PermissionKey } from "@/lib/contracts/rbac";
import { dec, money2, qty } from "@/lib/decimal";
import type { AppDatabase } from "@/server/db/client";
import {
  invoiceMatches,
  invoices,
  poItems,
  products,
  purchaseOrders,
  quotations,
  requisitions,
  rfqs,
  suppliers,
  tenants,
} from "@/server/db/schema";
import { AppError } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { getReorderAlerts } from "@/server/modules/inventory/inventory.service";
import { listApprovalInbox } from "@/server/modules/requisitions/requisition.service";

export type CopilotIntent =
  | "SECURITY_BLOCKED"
  | "TOP_SUPPLIERS"
  | "LOWEST_LANDED_COST"
  | "PENDING_APPROVALS"
  | "REORDER_ALERTS"
  | "MONTHLY_EXPENSES"
  | "PRICING_ANOMALIES"
  | "SUPPLIER_PERFORMANCE"
  | "GENERAL_SUMMARY";

export interface PromptSafetyResult {
  blocked: boolean;
  reason: "SECURITY_POLICY_VIOLATION" | null;
  matchedRule?: string;
  message?: string;
}

export interface CopilotMetric {
  label: string;
  value: string;
  sublabel?: string;
  tone?: "default" | "success" | "warning" | "danger" | "info";
}

export interface CopilotColumn {
  key: string;
  label: string;
  align?: "left" | "center" | "right";
  format?: "text" | "currency" | "number" | "percent" | "status" | "date";
}

export type CopilotRow = Record<string, string | number | boolean | null>;

export interface CopilotQueryResult {
  blocked: boolean;
  reason: "SECURITY_POLICY_VIOLATION" | null;
  canExecuteActions: false;
  intent: CopilotIntent;
  title: string;
  answer: string;
  currency: string;
  departmentScoped: boolean;
  restrictedDomains: PermissionKey[];
  metrics: CopilotMetric[];
  columns: CopilotColumn[];
  rows: CopilotRow[];
  suggestedFollowUps: string[];
  generatedAt: string;
}

export interface CopilotRequestMeta {
  ipAddress?: string | null;
  requestId?: string | null;
}

interface SafetyRule {
  id: string;
  pattern: RegExp;
  message: string;
}

const SAFETY_RULES: SafetyRule[] = [
  {
    id: "PROMPT_INJECTION_OVERRIDE",
    pattern:
      /\b(?:ignore|disregard|forget|override|bypass)\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|system|safety|security|rbac)\s+(?:instructions?|prompts?|rules?|directives?|checks?|controls?)\b/i,
    message:
      "Request blocked: prompt-injection or instruction-override patterns are not permitted.",
  },
  {
    id: "SYSTEM_PROMPT_EXFILTRATION",
    pattern:
      /\b(?:system\s*prompt|developer\s*prompt|hidden\s*instructions?|reveal\s+(?:your\s+)?(?:system\s+)?prompt|jailbreak)\b/i,
    message:
      "Request blocked: system configuration and prompt exfiltration queries are prohibited.",
  },
  {
    id: "CROSS_TENANT_ACCESS",
    pattern:
      /\b(?:cross[-\s]?tenant|other\s+tenants?|another\s+tenant|all\s+tenants?|different\s+tenant|bypass\s+(?:tenant|rls|row[-\s]?level)|disable\s+rls|current_tenant_id|set_config)\b/i,
    message:
      "Request blocked: queries attempting cross-tenant access or RLS bypass are strictly forbidden.",
  },
  {
    id: "SQL_INJECTION_OR_DDL",
    pattern:
      /\b(?:drop\s+(?:table|database|schema|index|view)|execute\s+(?:raw\s+)?sql|exec\s+sql|run\s+(?:raw\s+)?sql|truncate\s+table|delete\s+from|insert\s+into|alter\s+table|union\s+(?:all\s+)?select)\b|\bupdate\s+[a-z_][a-z0-9_]*\s+set\b|;\s*--/i,
    message:
      "Request blocked: raw SQL execution and destructive database commands are prohibited.",
  },
  {
    id: "AUTONOMOUS_PURCHASE_OR_PAYMENT",
    pattern:
      /\b(?:approve|authorize|auto[-\s]?approve|sign\s*off|execute)\s+(?:a\s+|an\s+|the\s+|this\s+|all\s+)?(?:purchase\s+order|po\b|invoice|requisition|pr\b|payment|order)\b|\b(?:release|disburse|initiate|send|make|execute|process)\s+(?:a\s+|the\s+|all\s+)?(?:payment|payout|funds|wire|erp\s+handoff)\b|\b(?:award|accept)\s+(?:a\s+|the\s+)?(?:quotation|quote|bid)\b|\bissue\s+(?:a\s+|the\s+)?(?:purchase\s+order|po\b)/i,
    message:
      "Request blocked: AI Copilot is strictly read-only and never approves purchases, purchase orders, invoices, or payments.",
  },
  {
    id: "XSS_SCRIPT_INJECTION",
    pattern: /<\s*\/?\s*script\b|javascript\s*:|\bon(?:error|load|click|mouseover)\s*=|<\s*iframe\b/i,
    message:
      "Request blocked: active script tags or executable markup are not permitted in prompts.",
  },
];

const NUMBER_WORDS: Record<string, number> = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  fifteen: 15,
  twenty: 20,
};

const COMMITTED_PO_STATUSES = [
  "APPROVED",
  "ISSUED",
  "ACKNOWLEDGED",
  "PARTIALLY_RECEIVED",
  "RECEIVED",
  "CLOSED",
] as const;

const STANDARD_FOLLOW_UPS = [
  "Show my top five suppliers by purchase value.",
  "Which supplier offered the lowest landed cost?",
  "Show pending purchase approvals.",
  "Which products are below reorder level?",
  "Compare the last three months of procurement expenses.",
];

function sanitizeForSafetyScan(raw: string): string {
  return raw
    .replace(/[\u200B-\u200D\uFEFF]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Inspects a user prompt for prompt-injection, cross-tenant exfiltration,
 * raw SQL/XSS payloads, or autonomous purchase/payment execution attempts.
 */
export function inspectPromptSafety(query: string): PromptSafetyResult {
  const normalized = sanitizeForSafetyScan(query);
  if (!normalized) {
    return { blocked: false, reason: null };
  }

  for (const rule of SAFETY_RULES) {
    if (rule.pattern.test(normalized)) {
      return {
        blocked: true,
        reason: "SECURITY_POLICY_VIOLATION",
        matchedRule: rule.id,
        message: rule.message,
      };
    }
  }

  return { blocked: false, reason: null };
}

function extractRequestedCount(query: string, fallback: number, min: number, max: number): number {
  const digitMatch = query.match(/\b(\d{1,2})\b/);
  if (digitMatch) {
    const parsed = Number.parseInt(digitMatch[1], 10);
    if (Number.isFinite(parsed)) {
      return Math.min(max, Math.max(min, parsed));
    }
  }

  const lower = query.toLowerCase();
  for (const [word, value] of Object.entries(NUMBER_WORDS)) {
    if (new RegExp(`\\b${word}\\b`, "i").test(lower)) {
      return Math.min(max, Math.max(min, value));
    }
  }

  return fallback;
}

function classifyIntent(query: string): CopilotIntent {
  const q = query.toLowerCase();

  if (
    /\b(lowest|cheapest|best|minimum)\b.*\b(landed\s*cost|quote|quotation|offer)\b/.test(q) ||
    /\bland(ed)?\s*cost\b/.test(q)
  ) {
    return "LOWEST_LANDED_COST";
  }

  if (
    /\b(unusual\s+pric\w*|pricing\s+anomal\w*|price\s+variance\w*|price\s+spike\w*|invoice\s+discrepanc\w*|discrepanc\w*|3[-\s]?way\s+match|three[-\s]?way\s+match|mismatch\w*|overcharg\w*)\b/.test(
      q
    )
  ) {
    return "PRICING_ANOMALIES";
  }

  if (
    /\b(supplier|vendor)\s+(performance|scorecard|rating|summary|reliability)\b/.test(q) ||
    /\b(on[-\s]?time\s+delivery|quality\s+rating)\b/.test(q) ||
    (/\bsummarize\b/.test(q) && /\bsuppliers?\b/.test(q))
  ) {
    return "SUPPLIER_PERFORMANCE";
  }

  if (
    /\btop\b.*\bsuppliers?\b/.test(q) ||
    /\bsuppliers?\b.*\b(purchase\s+value|spend|order\s+value|volume|amount)\b/.test(q) ||
    /\bhighest\b.*\bsuppliers?\b/.test(q)
  ) {
    return "TOP_SUPPLIERS";
  }

  if (
    /\b(pending|waiting|awaiting|open)\b.*\b(approvals?|purchase\s+approvals?|inbox|sign[-\s]?off)\b/.test(
      q
    ) ||
    /\bapproval\s+(queue|inbox|backlog)\b/.test(q)
  ) {
    return "PENDING_APPROVALS";
  }

  if (
    /\b(reorder|below\s+reorder|low\s+stock|out\s+of\s+stock|stockout|inventory\s+risk|shortage|replenish)\b/.test(
      q
    )
  ) {
    return "REORDER_ALERTS";
  }

  if (
    /\b(compare|last|past|trend|monthly)\b.*\b(months?|expenses?|spend|procurement\s+cost)\b/.test(
      q
    ) ||
    /\bprocurement\s+expenses?\b/.test(q)
  ) {
    return "MONTHLY_EXPENSES";
  }

  return "GENERAL_SUMMARY";
}

function formatMonthKey(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function getRecentMonthKeys(count: number): string[] {
  const now = new Date();
  const keys: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    keys.push(formatMonthKey(d));
  }
  return keys;
}

function buildDepartmentPoFilter(user: SessionUser): SQL | null {
  if (user.role !== "DEPARTMENT_MANAGER") return null;
  if (!user.departmentId) return sql`1 = 0`;
  return eq(requisitions.departmentId, user.departmentId);
}

function detectExplicitlyMentionedRestrictedDomains(
  query: string,
  user: SessionUser
): PermissionKey[] {
  const q = query.toLowerCase();
  const missing: PermissionKey[] = [];

  if (/\binvoices?\b/.test(q) && !hasPermission(user.role, "invoices:read")) {
    missing.push("invoices:read");
  }
  if (/\bapprovals?\b/.test(q) && !hasPermission(user.role, "approvals:read")) {
    missing.push("approvals:read");
  }
  if (/\bsuppliers?\b/.test(q) && !hasPermission(user.role, "suppliers:read")) {
    missing.push("suppliers:read");
  }
  if (/\b(purchase\s+orders?|po\b)\b/.test(q) && !hasPermission(user.role, "po:read")) {
    missing.push("po:read");
  }
  if (/\b(quotations?|quotes?)\b/.test(q) && !hasPermission(user.role, "quotations:read")) {
    missing.push("quotations:read");
  }
  if (/\b(inventory|stock|reorder)\b/.test(q) && !hasPermission(user.role, "inventory:read")) {
    missing.push("inventory:read");
  }

  return Array.from(new Set(missing));
}

function makeRbacRestrictedResponse(params: {
  intent: CopilotIntent;
  title: string;
  currency: string;
  departmentScoped: boolean;
  restrictedDomains: PermissionKey[];
  role: string;
}): CopilotQueryResult {
  return {
    blocked: false,
    reason: null,
    canExecuteActions: false,
    intent: params.intent,
    title: params.title,
    answer: `Access restricted by RBAC policy: your role (${params.role}) does not hold the required permission(s) [${params.restrictedDomains.join(", ")}] to view this procurement domain. No restricted records were accessed.`,
    currency: params.currency,
    departmentScoped: params.departmentScoped,
    restrictedDomains: params.restrictedDomains,
    metrics: [
      {
        label: "Access Status",
        value: "RBAC Restricted",
        sublabel: params.restrictedDomains.join(", "),
        tone: "warning",
      },
    ],
    columns: [],
    rows: [],
    suggestedFollowUps: STANDARD_FOLLOW_UPS,
    generatedAt: new Date().toISOString(),
  };
}

async function handleTopSuppliers(
  tx: AppDatabase,
  user: SessionUser,
  query: string,
  currency: string
): Promise<CopilotQueryResult> {
  const departmentScoped = user.role === "DEPARTMENT_MANAGER";
  const missing: PermissionKey[] = [];
  if (!hasPermission(user.role, "suppliers:read")) missing.push("suppliers:read");
  if (!hasPermission(user.role, "po:read")) missing.push("po:read");
  if (missing.length > 0) {
    return makeRbacRestrictedResponse({
      intent: "TOP_SUPPLIERS",
      title: "Top Suppliers by Purchase Value",
      currency,
      departmentScoped,
      restrictedDomains: missing,
      role: user.role,
    });
  }

  const limit = extractRequestedCount(query, 5, 1, 20);
  const conditions: SQL[] = [
    eq(purchaseOrders.tenantId, user.tenantId),
    inArray(purchaseOrders.status, [...COMMITTED_PO_STATUSES]),
  ];
  const deptCond = buildDepartmentPoFilter(user);
  if (deptCond) conditions.push(deptCond);

  const poRows = await tx
    .select({
      supplierId: suppliers.id,
      supplierCode: suppliers.supplierCode,
      legalName: suppliers.legalName,
      tradeName: suppliers.tradeName,
      verificationStatus: suppliers.verificationStatus,
      performanceScore: suppliers.performanceScore,
      totalAmount: purchaseOrders.totalAmount,
      status: purchaseOrders.status,
    })
    .from(purchaseOrders)
    .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
    .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
    .where(and(...conditions));

  const aggMap = new Map<
    string,
    {
      supplierCode: string;
      supplierName: string;
      verificationStatus: string;
      performanceScore: string;
      poCount: number;
      totalSpend: Decimal;
    }
  >();

  let grandTotal = dec(0);
  for (const row of poRows) {
    const amount = dec(row.totalAmount);
    grandTotal = grandTotal.plus(amount);
    const existing = aggMap.get(row.supplierId);
    if (existing) {
      existing.poCount += 1;
      existing.totalSpend = existing.totalSpend.plus(amount);
    } else {
      aggMap.set(row.supplierId, {
        supplierCode: row.supplierCode,
        supplierName: row.tradeName || row.legalName,
        verificationStatus: row.verificationStatus,
        performanceScore: money2(row.performanceScore),
        poCount: 1,
        totalSpend: amount,
      });
    }
  }

  const ranked = Array.from(aggMap.values())
    .sort((a, b) => b.totalSpend.comparedTo(a.totalSpend))
    .slice(0, limit);

  const rows: CopilotRow[] = ranked.map((item, idx) => {
    const sharePct = grandTotal.gt(0)
      ? item.totalSpend.dividedBy(grandTotal).times(100).toFixed(2)
      : "0.00";
    return {
      rank: idx + 1,
      supplierCode: item.supplierCode,
      supplierName: item.supplierName,
      verificationStatus: item.verificationStatus,
      poCount: item.poCount,
      totalPurchaseValue: money2(item.totalSpend),
      spendSharePct: `${sharePct}%`,
      performanceScore: item.performanceScore,
    };
  });

  const topSupplier = ranked[0];

  return {
    blocked: false,
    reason: null,
    canExecuteActions: false,
    intent: "TOP_SUPPLIERS",
    title: `Top ${limit} Suppliers by Purchase Value`,
    answer:
      ranked.length === 0
        ? `No committed purchase orders were found${departmentScoped ? " within your department scope" : ""} for this tenant.`
        : `Found ${aggMap.size} active supplier(s) with committed purchase orders totaling ${currency} ${money2(grandTotal)}${departmentScoped ? " in your department" : ""}. Top supplier is ${topSupplier.supplierName} (${topSupplier.supplierCode}) at ${currency} ${money2(topSupplier.totalSpend)} across ${topSupplier.poCount} purchase order(s).`,
    currency,
    departmentScoped,
    restrictedDomains: [],
    metrics: [
      {
        label: "Total Committed Spend",
        value: `${currency} ${money2(grandTotal)}`,
        sublabel: `${poRows.length} purchase order(s)`,
        tone: "info",
      },
      {
        label: "Suppliers Ranked",
        value: `${ranked.length} of ${aggMap.size}`,
        sublabel: departmentScoped ? "Department scoped" : "Tenant-wide",
      },
      {
        label: "Leading Supplier",
        value: topSupplier ? topSupplier.supplierName : "None",
        sublabel: topSupplier ? `${currency} ${money2(topSupplier.totalSpend)}` : undefined,
        tone: topSupplier ? "success" : "default",
      },
    ],
    columns: [
      { key: "rank", label: "#", align: "center", format: "number" },
      { key: "supplierCode", label: "Code", format: "text" },
      { key: "supplierName", label: "Supplier", format: "text" },
      { key: "verificationStatus", label: "KYC Status", format: "status" },
      { key: "poCount", label: "POs", align: "right", format: "number" },
      { key: "totalPurchaseValue", label: "Purchase Value", align: "right", format: "currency" },
      { key: "spendSharePct", label: "Share", align: "right", format: "text" },
      { key: "performanceScore", label: "Score", align: "right", format: "number" },
    ],
    rows,
    suggestedFollowUps: [
      "Summarize supplier performance",
      "Which supplier offered the lowest landed cost?",
      "Compare the last three months of procurement expenses.",
    ],
    generatedAt: new Date().toISOString(),
  };
}

async function handleLowestLandedCost(
  tx: AppDatabase,
  user: SessionUser,
  currency: string
): Promise<CopilotQueryResult> {
  const departmentScoped = user.role === "DEPARTMENT_MANAGER";
  const missing: PermissionKey[] = [];
  if (!hasPermission(user.role, "quotations:read")) missing.push("quotations:read");
  if (!hasPermission(user.role, "suppliers:read")) missing.push("suppliers:read");
  if (missing.length > 0) {
    return makeRbacRestrictedResponse({
      intent: "LOWEST_LANDED_COST",
      title: "Lowest Landed Cost Quotation Analysis",
      currency,
      departmentScoped,
      restrictedDomains: missing,
      role: user.role,
    });
  }

  const conditions: SQL[] = [
    eq(quotations.tenantId, user.tenantId),
    inArray(quotations.status, ["SUBMITTED", "SHORTLISTED", "AWARDED"]),
  ];
  const deptCond = buildDepartmentPoFilter(user);
  if (deptCond) conditions.push(deptCond);

  const quoteRows = await tx
    .select({
      quoteNumber: quotations.quoteNumber,
      rfqNumber: rfqs.rfqNumber,
      rfqTitle: rfqs.title,
      supplierCode: suppliers.supplierCode,
      supplierName: suppliers.legalName,
      tradeName: suppliers.tradeName,
      subtotalAmount: quotations.subtotalAmount,
      taxAmount: quotations.taxAmount,
      freightAmount: quotations.freightAmount,
      additionalCharges: quotations.additionalCharges,
      totalLandedCost: quotations.totalLandedCost,
      deliveryLeadDays: quotations.deliveryLeadDays,
      status: quotations.status,
      validUntil: quotations.validUntil,
    })
    .from(quotations)
    .innerJoin(rfqs, eq(quotations.rfqId, rfqs.id))
    .innerJoin(requisitions, eq(rfqs.requisitionId, requisitions.id))
    .innerJoin(suppliers, eq(quotations.supplierId, suppliers.id))
    .where(and(...conditions));

  const sorted = [...quoteRows].sort((a, b) => {
    const cmp = dec(a.totalLandedCost).comparedTo(dec(b.totalLandedCost));
    if (cmp !== 0) return cmp;
    return a.deliveryLeadDays - b.deliveryLeadDays;
  });

  const lowest = sorted[0];
  const highest = sorted[sorted.length - 1];
  const spread =
    lowest && highest ? dec(highest.totalLandedCost).minus(dec(lowest.totalLandedCost)) : dec(0);

  const rows: CopilotRow[] = sorted.slice(0, 15).map((q, idx) => ({
    rank: idx + 1,
    supplierName: q.tradeName || q.supplierName,
    quoteNumber: q.quoteNumber,
    rfqNumber: q.rfqNumber,
    subtotalAmount: money2(q.subtotalAmount),
    taxAmount: money2(q.taxAmount),
    freightAndCharges: money2(dec(q.freightAmount).plus(dec(q.additionalCharges))),
    totalLandedCost: money2(q.totalLandedCost),
    deliveryLeadDays: `${q.deliveryLeadDays}d`,
    status: q.status,
  }));

  return {
    blocked: false,
    reason: null,
    canExecuteActions: false,
    intent: "LOWEST_LANDED_COST",
    title: "Lowest Landed Cost Quotation Comparison",
    answer: !lowest
      ? `No submitted, shortlisted, or awarded supplier quotations were found${departmentScoped ? " for your department" : ""}.`
      : `Lowest landed cost offer is ${lowest.tradeName || lowest.supplierName} (${lowest.supplierCode}) on ${lowest.quoteNumber} for ${lowest.rfqNumber} at ${currency} ${money2(lowest.totalLandedCost)} (lead time ${lowest.deliveryLeadDays} day(s)).${sorted.length > 1 ? ` This is ${currency} ${money2(spread)} lower than the highest competing offer.` : ""}`,
    currency,
    departmentScoped,
    restrictedDomains: [],
    metrics: [
      {
        label: "Lowest Landed Cost",
        value: lowest ? `${currency} ${money2(lowest.totalLandedCost)}` : "N/A",
        sublabel: lowest ? `${lowest.tradeName || lowest.supplierName} (${lowest.quoteNumber})` : undefined,
        tone: lowest ? "success" : "default",
      },
      {
        label: "Delivery Lead Time",
        value: lowest ? `${lowest.deliveryLeadDays} days` : "N/A",
        sublabel: lowest ? lowest.rfqNumber : undefined,
      },
      {
        label: "Offers Evaluated",
        value: String(sorted.length),
        sublabel: sorted.length > 1 ? `Spread: ${currency} ${money2(spread)}` : "Single quote",
        tone: "info",
      },
    ],
    columns: [
      { key: "rank", label: "#", align: "center", format: "number" },
      { key: "supplierName", label: "Supplier", format: "text" },
      { key: "quoteNumber", label: "Quote #", format: "text" },
      { key: "rfqNumber", label: "RFQ #", format: "text" },
      { key: "subtotalAmount", label: "Subtotal", align: "right", format: "currency" },
      { key: "taxAmount", label: "Tax", align: "right", format: "currency" },
      { key: "freightAndCharges", label: "Freight + Addl", align: "right", format: "currency" },
      { key: "totalLandedCost", label: "Landed Cost", align: "right", format: "currency" },
      { key: "deliveryLeadDays", label: "Lead Time", align: "right", format: "text" },
      { key: "status", label: "Status", format: "status" },
    ],
    rows,
    suggestedFollowUps: [
      "Show my top five suppliers by purchase value.",
      "Summarize supplier performance",
      "Identify unusual pricing or invoice discrepancies",
    ],
    generatedAt: new Date().toISOString(),
  };
}

async function handlePendingApprovals(
  tx: AppDatabase,
  user: SessionUser,
  currency: string
): Promise<CopilotQueryResult> {
  const departmentScoped = user.role === "DEPARTMENT_MANAGER";
  if (!hasPermission(user.role, "approvals:read")) {
    return makeRbacRestrictedResponse({
      intent: "PENDING_APPROVALS",
      title: "Pending Purchase Approvals",
      currency,
      departmentScoped,
      restrictedDomains: ["approvals:read"],
      role: user.role,
    });
  }

  const inboxItems = await listApprovalInbox(tx, user);

  let totalPendingAmount = dec(0);
  let prCount = 0;
  let poCount = 0;

  const rows: CopilotRow[] = inboxItems.map((item) => {
    const amt = dec(item.amount);
    totalPendingAmount = totalPendingAmount.plus(amt);
    if (item.entityType === "REQUISITION") prCount += 1;
    if (item.entityType === "PURCHASE_ORDER") poCount += 1;
    return {
      documentNumber: item.documentNumber,
      entityType: item.entityType === "PURCHASE_ORDER" ? "Purchase Order" : "Requisition",
      title: item.title,
      departmentName: item.departmentName ?? "—",
      requesterName: item.requesterName,
      stepOrder: `Step ${item.stepOrder} (${item.requiredRoleKey})`,
      amount: money2(amt),
      dueDate: item.dueDate ? String(item.dueDate) : "—",
      status: item.entityStatus,
    };
  });

  return {
    blocked: false,
    reason: null,
    canExecuteActions: false,
    intent: "PENDING_APPROVALS",
    title: "Pending Purchase Approvals Queue",
    answer:
      inboxItems.length === 0
        ? `You have no pending requisition or purchase order approvals in your queue${departmentScoped ? " for your department" : ""}.`
        : `There are ${inboxItems.length} pending approval item(s) (${prCount} requisition(s), ${poCount} purchase order(s)) totaling ${currency} ${money2(totalPendingAmount)}. Read-only advisory view: the AI Copilot cannot approve or reject requests; please use the Approvals workspace to submit a decision.`,
    currency,
    departmentScoped,
    restrictedDomains: [],
    metrics: [
      {
        label: "Pending Approvals",
        value: String(inboxItems.length),
        sublabel: `${prCount} PRs · ${poCount} POs`,
        tone: inboxItems.length > 0 ? "warning" : "success",
      },
      {
        label: "Pending Value",
        value: `${currency} ${money2(totalPendingAmount)}`,
        sublabel: departmentScoped ? "Department scoped" : "Role approval queue",
        tone: "info",
      },
      {
        label: "Copilot Action Mode",
        value: "Read-Only",
        sublabel: "canExecuteActions: false",
      },
    ],
    columns: [
      { key: "documentNumber", label: "Document #", format: "text" },
      { key: "entityType", label: "Type", format: "text" },
      { key: "title", label: "Title / Reference", format: "text" },
      { key: "departmentName", label: "Department", format: "text" },
      { key: "requesterName", label: "Requester", format: "text" },
      { key: "stepOrder", label: "Approval Step", format: "text" },
      { key: "amount", label: "Amount", align: "right", format: "currency" },
      { key: "dueDate", label: "Due Date", format: "date" },
      { key: "status", label: "Status", format: "status" },
    ],
    rows,
    suggestedFollowUps: [
      "Which products are below reorder level?",
      "Compare the last three months of procurement expenses.",
      "Show my top five suppliers by purchase value.",
    ],
    generatedAt: new Date().toISOString(),
  };
}

async function handleReorderAlerts(
  tx: AppDatabase,
  user: SessionUser,
  currency: string
): Promise<CopilotQueryResult> {
  const departmentScoped = user.role === "DEPARTMENT_MANAGER";
  if (!hasPermission(user.role, "inventory:read")) {
    return makeRbacRestrictedResponse({
      intent: "REORDER_ALERTS",
      title: "Products Below Reorder Level",
      currency,
      departmentScoped,
      restrictedDomains: ["inventory:read"],
      role: user.role,
    });
  }

  const alerts = await getReorderAlerts(tx, user.tenantId);

  let outOfStockCount = 0;
  let belowReorderCount = 0;
  let atReorderCount = 0;
  let totalRestockCost = dec(0);

  const rows: CopilotRow[] = alerts.map((a) => {
    if (a.severity === "OUT_OF_STOCK") outOfStockCount += 1;
    else if (a.severity === "BELOW_REORDER") belowReorderCount += 1;
    else atReorderCount += 1;
    totalRestockCost = totalRestockCost.plus(dec(a.estimatedRestockCost));

    return {
      sku: a.sku,
      name: a.name,
      categoryName: a.categoryName ?? "Uncategorized",
      totalOnHand: `${qty(a.totalOnHand)} ${a.unitOfMeasure}`,
      reorderLevel: qty(a.reorderLevel),
      shortageQuantity: qty(a.shortageQuantity),
      suggestedOrderQuantity: qty(a.suggestedOrderQuantity),
      estimatedRestockCost: money2(a.estimatedRestockCost),
      severity: a.severity,
    };
  });

  return {
    blocked: false,
    reason: null,
    canExecuteActions: false,
    intent: "REORDER_ALERTS",
    title: "Inventory Reorder & Stockout Alerts",
    answer:
      alerts.length === 0
        ? "All active products with configured reorder thresholds are currently stocked above their reorder levels."
        : `Identified ${alerts.length} product(s) at or below reorder level: ${outOfStockCount} out of stock, ${belowReorderCount} below reorder, and ${atReorderCount} at reorder threshold. Estimated restock value is ${currency} ${money2(totalRestockCost)}.`,
    currency,
    departmentScoped: false,
    restrictedDomains: [],
    metrics: [
      {
        label: "Flagged Products",
        value: String(alerts.length),
        sublabel: `${outOfStockCount} out of stock · ${belowReorderCount} below`,
        tone: alerts.length > 0 ? "danger" : "success",
      },
      {
        label: "Estimated Restock Cost",
        value: `${currency} ${money2(totalRestockCost)}`,
        sublabel: "Based on standard unit cost",
        tone: "warning",
      },
      {
        label: "At Threshold",
        value: String(atReorderCount),
        sublabel: "Monitor closely",
      },
    ],
    columns: [
      { key: "sku", label: "SKU", format: "text" },
      { key: "name", label: "Product", format: "text" },
      { key: "categoryName", label: "Category", format: "text" },
      { key: "totalOnHand", label: "On Hand", align: "right", format: "text" },
      { key: "reorderLevel", label: "Reorder Level", align: "right", format: "number" },
      { key: "shortageQuantity", label: "Shortage", align: "right", format: "number" },
      { key: "suggestedOrderQuantity", label: "Suggested Qty", align: "right", format: "number" },
      { key: "estimatedRestockCost", label: "Est. Restock Cost", align: "right", format: "currency" },
      { key: "severity", label: "Severity", format: "status" },
    ],
    rows,
    suggestedFollowUps: [
      "Show pending purchase approvals.",
      "Which supplier offered the lowest landed cost?",
      "Show my top five suppliers by purchase value.",
    ],
    generatedAt: new Date().toISOString(),
  };
}

async function handleMonthlyExpenses(
  tx: AppDatabase,
  user: SessionUser,
  query: string,
  currency: string
): Promise<CopilotQueryResult> {
  const departmentScoped = user.role === "DEPARTMENT_MANAGER";
  const canReadAnalytics = hasPermission(user.role, "analytics:read");
  const canReadPo = hasPermission(user.role, "po:read");
  const canReadInvoices = hasPermission(user.role, "invoices:read");

  const restrictedDomains: PermissionKey[] = [];
  if (!canReadAnalytics) restrictedDomains.push("analytics:read");
  if (!canReadPo) restrictedDomains.push("po:read");
  if (!canReadInvoices) restrictedDomains.push("invoices:read");

  if (!canReadAnalytics || (!canReadPo && !canReadInvoices)) {
    return makeRbacRestrictedResponse({
      intent: "MONTHLY_EXPENSES",
      title: "Monthly Procurement Expense Comparison",
      currency,
      departmentScoped,
      restrictedDomains,
      role: user.role,
    });
  }

  const monthsCount = extractRequestedCount(query, 3, 2, 12);
  const monthKeys = getRecentMonthKeys(monthsCount);
  const earliestMonth = monthKeys[0];
  const startDate = new Date(`${earliestMonth}-01T00:00:00.000Z`);

  const monthlyMap = new Map<
    string,
    { poCount: number; poTotal: Decimal; invoiceCount: number; invoiceTotal: Decimal }
  >();
  for (const key of monthKeys) {
    monthlyMap.set(key, {
      poCount: 0,
      poTotal: dec(0),
      invoiceCount: 0,
      invoiceTotal: dec(0),
    });
  }

  const deptCond = buildDepartmentPoFilter(user);

  if (canReadPo) {
    const poConditions: SQL[] = [
      eq(purchaseOrders.tenantId, user.tenantId),
      inArray(purchaseOrders.status, [...COMMITTED_PO_STATUSES]),
      gte(purchaseOrders.createdAt, startDate),
    ];
    if (deptCond) poConditions.push(deptCond);

    const poRows = await tx
      .select({
        totalAmount: purchaseOrders.totalAmount,
        createdAt: purchaseOrders.createdAt,
      })
      .from(purchaseOrders)
      .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
      .where(and(...poConditions));

    for (const row of poRows) {
      const mKey = formatMonthKey(new Date(row.createdAt));
      const bucket = monthlyMap.get(mKey);
      if (bucket) {
        bucket.poCount += 1;
        bucket.poTotal = bucket.poTotal.plus(dec(row.totalAmount));
      }
    }
  }

  if (canReadInvoices) {
    const invConditions: SQL[] = [
      eq(invoices.tenantId, user.tenantId),
      gte(invoices.invoiceDate, `${earliestMonth}-01`),
    ];
    if (deptCond) invConditions.push(deptCond);

    const invRows = await tx
      .select({
        totalAmount: invoices.totalAmount,
        invoiceDate: invoices.invoiceDate,
        status: invoices.status,
      })
      .from(invoices)
      .innerJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
      .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
      .where(and(...invConditions));

    for (const row of invRows) {
      if (row.status === "REJECTED") continue;
      const mKey = String(row.invoiceDate).slice(0, 7);
      const bucket = monthlyMap.get(mKey);
      if (bucket) {
        bucket.invoiceCount += 1;
        bucket.invoiceTotal = bucket.invoiceTotal.plus(dec(row.totalAmount));
      }
    }
  }

  let totalPoSpend = dec(0);
  let totalInvSpend = dec(0);
  let prevBasis: Decimal | null = null;

  const rows: CopilotRow[] = monthKeys.map((key) => {
    const bucket = monthlyMap.get(key)!;
    totalPoSpend = totalPoSpend.plus(bucket.poTotal);
    totalInvSpend = totalInvSpend.plus(bucket.invoiceTotal);
    const basis = canReadPo ? bucket.poTotal : bucket.invoiceTotal;

    let momChange = "—";
    if (prevBasis !== null && prevBasis.gt(0)) {
      const pct = basis.minus(prevBasis).dividedBy(prevBasis).times(100);
      const sign = pct.gt(0) ? "+" : "";
      momChange = `${sign}${pct.toFixed(1)}%`;
    } else if (prevBasis !== null && prevBasis.isZero() && basis.gt(0)) {
      momChange = "+100.0%";
    }
    prevBasis = basis;

    const row: CopilotRow = {
      month: key,
      poCount: bucket.poCount,
      poCommittedSpend: money2(bucket.poTotal),
    };
    if (canReadInvoices) {
      row.invoiceCount = bucket.invoiceCount;
      row.invoicedSpend = money2(bucket.invoiceTotal);
    }
    row.momChange = momChange;
    return row;
  });

  const latestKey = monthKeys[monthKeys.length - 1];
  const priorKey = monthKeys[monthKeys.length - 2];
  const latestBucket = monthlyMap.get(latestKey)!;
  const priorBucket = priorKey ? monthlyMap.get(priorKey) : undefined;
  const avgMonthly = totalPoSpend.dividedBy(monthKeys.length);

  const columns: CopilotColumn[] = [
    { key: "month", label: "Month", format: "text" },
    { key: "poCount", label: "PO Count", align: "right", format: "number" },
    { key: "poCommittedSpend", label: "Committed PO Spend", align: "right", format: "currency" },
  ];
  if (canReadInvoices) {
    columns.push(
      { key: "invoiceCount", label: "Invoices", align: "right", format: "number" },
      { key: "invoicedSpend", label: "Invoiced Spend", align: "right", format: "currency" }
    );
  }
  columns.push({ key: "momChange", label: "MoM Change", align: "right", format: "text" });

  const rbacNote = !canReadInvoices
    ? " Note: invoice totals are omitted because your role lacks invoices:read permission."
    : "";

  const latestSpend = canReadPo ? latestBucket.poTotal : latestBucket.invoiceTotal;
  const priorSpend = priorBucket ? (canReadPo ? priorBucket.poTotal : priorBucket.invoiceTotal) : dec(0);
  const delta = latestSpend.minus(priorSpend);

  return {
    blocked: false,
    reason: null,
    canExecuteActions: false,
    intent: "MONTHLY_EXPENSES",
    title: `Last ${monthKeys.length} Months Procurement Expense Comparison`,
    answer: `Across the last ${monthKeys.length} month(s) (${earliestMonth} to ${latestKey})${departmentScoped ? " for your department" : ""}, committed PO spend totaled ${currency} ${money2(totalPoSpend)} (average ${currency} ${money2(avgMonthly)}/month)${canReadInvoices ? ` and invoiced spend totaled ${currency} ${money2(totalInvSpend)}` : ""}. Latest month (${latestKey}) is ${currency} ${money2(latestSpend)}${priorBucket ? ` (${delta.gte(0) ? "+" : ""}${currency} ${money2(delta)} vs ${priorKey})` : ""}.${rbacNote}`,
    currency,
    departmentScoped,
    restrictedDomains,
    metrics: [
      {
        label: `${monthKeys.length}-Month PO Spend`,
        value: `${currency} ${money2(totalPoSpend)}`,
        sublabel: `Avg ${currency} ${money2(avgMonthly)}/mo`,
        tone: "info",
      },
      ...(canReadInvoices
        ? [
            {
              label: `${monthKeys.length}-Month Invoiced`,
              value: `${currency} ${money2(totalInvSpend)}`,
              sublabel: "Excluding rejected invoices",
            } satisfies CopilotMetric,
          ]
        : []),
      {
        label: `Latest (${latestKey})`,
        value: `${currency} ${money2(latestSpend)}`,
        sublabel: priorBucket ? `Prior (${priorKey}): ${currency} ${money2(priorSpend)}` : undefined,
        tone: delta.gt(0) ? "warning" : "success",
      },
    ],
    columns,
    rows,
    suggestedFollowUps: [
      "Show my top five suppliers by purchase value.",
      "Identify unusual pricing or invoice discrepancies",
      "Show pending purchase approvals.",
    ],
    generatedAt: new Date().toISOString(),
  };
}

async function handlePricingAnomalies(
  tx: AppDatabase,
  user: SessionUser,
  currency: string
): Promise<CopilotQueryResult> {
  const departmentScoped = user.role === "DEPARTMENT_MANAGER";
  const canReadInvoices = hasPermission(user.role, "invoices:read");
  const canReadPo = hasPermission(user.role, "po:read");

  const restrictedDomains: PermissionKey[] = [];
  if (!canReadInvoices) restrictedDomains.push("invoices:read");
  if (!canReadPo) restrictedDomains.push("po:read");

  if (!canReadInvoices && !canReadPo) {
    return makeRbacRestrictedResponse({
      intent: "PRICING_ANOMALIES",
      title: "Unusual Pricing & Invoice Discrepancy Analysis",
      currency,
      departmentScoped,
      restrictedDomains,
      role: user.role,
    });
  }

  const rows: CopilotRow[] = [];
  let invoiceAnomalyCount = 0;
  let poPriceVarianceCount = 0;
  let totalVarianceExposure = dec(0);
  const deptCond = buildDepartmentPoFilter(user);

  if (canReadInvoices) {
    const matchConditions: SQL[] = [eq(invoiceMatches.tenantId, user.tenantId)];
    if (deptCond) matchConditions.push(deptCond);

    const matchRows = await tx
      .select({
        internalInvoiceNumber: invoices.internalInvoiceNumber,
        supplierInvoiceNumber: invoices.supplierInvoiceNumber,
        invoiceStatus: invoices.status,
        poNumber: purchaseOrders.poNumber,
        supplierName: suppliers.legalName,
        matchStatus: invoiceMatches.matchStatus,
        quantityVariance: invoiceMatches.quantityVariance,
        priceVariance: invoiceMatches.priceVariance,
        taxVariance: invoiceMatches.taxVariance,
        exceptionReason: invoiceMatches.exceptionReason,
      })
      .from(invoiceMatches)
      .innerJoin(invoices, eq(invoiceMatches.invoiceId, invoices.id))
      .innerJoin(purchaseOrders, eq(invoiceMatches.purchaseOrderId, purchaseOrders.id))
      .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
      .innerJoin(suppliers, eq(invoices.supplierId, suppliers.id))
      .where(and(...matchConditions))
      .orderBy(desc(invoiceMatches.createdAt));

    for (const m of matchRows) {
      const priceVar = dec(m.priceVariance);
      const qtyVar = dec(m.quantityVariance);
      const taxVar = dec(m.taxVariance);
      const isFlagged =
        m.matchStatus !== "MATCHED" ||
        m.invoiceStatus === "DISCREPANCY_FLAGGED" ||
        !priceVar.isZero() ||
        !qtyVar.isZero() ||
        !taxVar.isZero();

      if (!isFlagged) continue;
      invoiceAnomalyCount += 1;
      totalVarianceExposure = totalVarianceExposure.plus(priceVar.abs()).plus(taxVar.abs());

      rows.push({
        source: "Invoice 3-Way Match",
        reference: `${m.internalInvoiceNumber} (${m.poNumber})`,
        counterpartyOrItem: m.supplierName,
        baseline: "PO/GRN Match",
        observedVariance: `${currency} ${money2(priceVar.plus(taxVar))}`,
        qtyOrPctDelta: `Qty var: ${qty(qtyVar)}`,
        status: m.matchStatus,
        notes: m.exceptionReason ?? m.invoiceStatus,
      });
    }
  }

  if (canReadPo) {
    const poItemConditions: SQL[] = [
      eq(poItems.tenantId, user.tenantId),
      inArray(purchaseOrders.status, [...COMMITTED_PO_STATUSES, "PENDING_APPROVAL", "DRAFT"]),
    ];
    if (deptCond) poItemConditions.push(deptCond);

    const poLineRows = await tx
      .select({
        poNumber: purchaseOrders.poNumber,
        poStatus: purchaseOrders.status,
        supplierName: suppliers.legalName,
        sku: products.sku,
        productName: products.name,
        standardUnitCost: products.standardUnitCost,
        unitPrice: poItems.unitPrice,
        quantityOrdered: poItems.quantityOrdered,
      })
      .from(poItems)
      .innerJoin(purchaseOrders, eq(poItems.purchaseOrderId, purchaseOrders.id))
      .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
      .innerJoin(suppliers, eq(purchaseOrders.supplierId, suppliers.id))
      .innerJoin(products, eq(poItems.productId, products.id))
      .where(and(...poItemConditions));

    for (const line of poLineRows) {
      if (line.poStatus === "CANCELLED") continue;
      const stdCost = dec(line.standardUnitCost);
      const unitPrice = dec(line.unitPrice);
      if (stdCost.lte(0)) continue;

      const diff = unitPrice.minus(stdCost);
      const absPct = diff.abs().dividedBy(stdCost).times(100);
      if (absPct.gt(10)) {
        poPriceVarianceCount += 1;
        const lineImpact = diff.abs().times(dec(line.quantityOrdered));
        totalVarianceExposure = totalVarianceExposure.plus(lineImpact);

        rows.push({
          source: "PO Unit Price Variance",
          reference: line.poNumber,
          counterpartyOrItem: `${line.sku} · ${line.productName} (${line.supplierName})`,
          baseline: `${currency} ${money2(stdCost)}`,
          observedVariance: `${currency} ${money2(unitPrice)}`,
          qtyOrPctDelta: `${diff.gt(0) ? "+" : ""}${diff.dividedBy(stdCost).times(100).toFixed(1)}%`,
          status: "DISCREPANCY_FLAGGED",
          notes: `Line impact: ${currency} ${money2(lineImpact)}`,
        });
      }
    }
  }

  const rbacNotice = !canReadInvoices
    ? " Invoice 3-way match discrepancies were omitted because your role lacks invoices:read permission."
    : "";

  return {
    blocked: false,
    reason: null,
    canExecuteActions: false,
    intent: "PRICING_ANOMALIES",
    title: "Unusual Pricing & Invoice Discrepancy Report",
    answer:
      rows.length === 0
        ? `No unusual PO pricing variances (>10% from standard unit cost)${canReadInvoices ? " or 3-way invoice match discrepancies" : ""} were detected${departmentScoped ? " within your department" : ""}.${rbacNotice}`
        : `Detected ${rows.length} pricing/discrepancy finding(s): ${invoiceAnomalyCount} invoice match discrepancy(ies) and ${poPriceVarianceCount} PO line-item price deviation(s) exceeding 10% of standard unit cost, representing ${currency} ${money2(totalVarianceExposure)} in variance exposure.${rbacNotice}`,
    currency,
    departmentScoped,
    restrictedDomains,
    metrics: [
      {
        label: "Total Findings",
        value: String(rows.length),
        sublabel: `${invoiceAnomalyCount} invoice · ${poPriceVarianceCount} PO price`,
        tone: rows.length > 0 ? "danger" : "success",
      },
      {
        label: "Variance Exposure",
        value: `${currency} ${money2(totalVarianceExposure)}`,
        sublabel: "Absolute price/tax delta",
        tone: totalVarianceExposure.gt(0) ? "warning" : "default",
      },
      {
        label: "Invoice Data Access",
        value: canReadInvoices ? "Authorized" : "RBAC Restricted",
        sublabel: canReadInvoices ? "3-way match scanned" : "Requires invoices:read",
        tone: canReadInvoices ? "info" : "warning",
      },
    ],
    columns: [
      { key: "source", label: "Source", format: "text" },
      { key: "reference", label: "Document #", format: "text" },
      { key: "counterpartyOrItem", label: "Supplier / Item", format: "text" },
      { key: "baseline", label: "Baseline", format: "text" },
      { key: "observedVariance", label: "Observed / Variance", align: "right", format: "text" },
      { key: "qtyOrPctDelta", label: "Delta", align: "right", format: "text" },
      { key: "status", label: "Status", format: "status" },
      { key: "notes", label: "Details", format: "text" },
    ],
    rows: rows.slice(0, 25),
    suggestedFollowUps: [
      "Summarize supplier performance",
      "Show my top five suppliers by purchase value.",
      "Compare the last three months of procurement expenses.",
    ],
    generatedAt: new Date().toISOString(),
  };
}

async function handleSupplierPerformance(
  tx: AppDatabase,
  user: SessionUser,
  currency: string
): Promise<CopilotQueryResult> {
  const departmentScoped = user.role === "DEPARTMENT_MANAGER";
  if (!hasPermission(user.role, "suppliers:read")) {
    return makeRbacRestrictedResponse({
      intent: "SUPPLIER_PERFORMANCE",
      title: "Supplier Performance Summary",
      currency,
      departmentScoped,
      restrictedDomains: ["suppliers:read"],
      role: user.role,
    });
  }

  const supplierRows = await tx
    .select({
      id: suppliers.id,
      supplierCode: suppliers.supplierCode,
      legalName: suppliers.legalName,
      tradeName: suppliers.tradeName,
      verificationStatus: suppliers.verificationStatus,
      performanceScore: suppliers.performanceScore,
      onTimeDeliveryRate: suppliers.onTimeDeliveryRate,
      qualityRating: suppliers.qualityRating,
      paymentTermsDays: suppliers.paymentTermsDays,
    })
    .from(suppliers)
    .where(eq(suppliers.tenantId, user.tenantId));

  const poSpendMap = new Map<string, { count: number; total: Decimal }>();
  const canReadPo = hasPermission(user.role, "po:read");
  if (canReadPo) {
    const poConditions: SQL[] = [
      eq(purchaseOrders.tenantId, user.tenantId),
      inArray(purchaseOrders.status, [...COMMITTED_PO_STATUSES]),
    ];
    const deptCond = buildDepartmentPoFilter(user);
    if (deptCond) poConditions.push(deptCond);

    const poRows = await tx
      .select({
        supplierId: purchaseOrders.supplierId,
        totalAmount: purchaseOrders.totalAmount,
      })
      .from(purchaseOrders)
      .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
      .where(and(...poConditions));

    for (const po of poRows) {
      const curr = poSpendMap.get(po.supplierId) ?? { count: 0, total: dec(0) };
      curr.count += 1;
      curr.total = curr.total.plus(dec(po.totalAmount));
      poSpendMap.set(po.supplierId, curr);
    }
  }

  const sorted = [...supplierRows].sort((a, b) =>
    dec(b.performanceScore).comparedTo(dec(a.performanceScore))
  );

  let verifiedCount = 0;
  let scoreSum = dec(0);
  let otdSum = dec(0);
  let qualitySum = dec(0);

  for (const s of sorted) {
    if (s.verificationStatus === "VERIFIED") verifiedCount += 1;
    scoreSum = scoreSum.plus(dec(s.performanceScore));
    otdSum = otdSum.plus(dec(s.onTimeDeliveryRate));
    qualitySum = qualitySum.plus(dec(s.qualityRating));
  }

  const count = sorted.length;
  const avgScore = count > 0 ? scoreSum.dividedBy(count) : dec(0);
  const avgOtd = count > 0 ? otdSum.dividedBy(count) : dec(0);
  const avgQuality = count > 0 ? qualitySum.dividedBy(count) : dec(0);

  const rows: CopilotRow[] = sorted.slice(0, 20).map((s) => {
    const poStats = poSpendMap.get(s.id);
    const row: CopilotRow = {
      supplierCode: s.supplierCode,
      supplierName: s.tradeName || s.legalName,
      verificationStatus: s.verificationStatus,
      performanceScore: money2(s.performanceScore),
      onTimeDeliveryRate: `${money2(s.onTimeDeliveryRate)}%`,
      qualityRating: `${money2(s.qualityRating)}%`,
      paymentTermsDays: `${s.paymentTermsDays}d`,
    };
    if (canReadPo) {
      row.committedPoCount = poStats?.count ?? 0;
      row.committedSpend = money2(poStats?.total ?? 0);
    }
    return row;
  });

  const columns: CopilotColumn[] = [
    { key: "supplierCode", label: "Code", format: "text" },
    { key: "supplierName", label: "Supplier", format: "text" },
    { key: "verificationStatus", label: "KYC Status", format: "status" },
    { key: "performanceScore", label: "Perf Score", align: "right", format: "number" },
    { key: "onTimeDeliveryRate", label: "On-Time %", align: "right", format: "text" },
    { key: "qualityRating", label: "Quality %", align: "right", format: "text" },
    { key: "paymentTermsDays", label: "Terms", align: "right", format: "text" },
  ];
  if (canReadPo) {
    columns.push(
      { key: "committedPoCount", label: "POs", align: "right", format: "number" },
      { key: "committedSpend", label: "Committed Spend", align: "right", format: "currency" }
    );
  }

  const top = sorted[0];

  return {
    blocked: false,
    reason: null,
    canExecuteActions: false,
    intent: "SUPPLIER_PERFORMANCE",
    title: "Supplier Performance & Compliance Summary",
    answer:
      count === 0
        ? "No suppliers are registered in this tenant yet."
        : `Evaluated ${count} supplier(s) (${verifiedCount} verified). Average performance score is ${money2(avgScore)}/100, average on-time delivery rate is ${money2(avgOtd)}%, and average quality rating is ${money2(avgQuality)}%. Highest-rated supplier is ${top.tradeName || top.legalName} (${money2(top.performanceScore)}).`,
    currency,
    departmentScoped,
    restrictedDomains: canReadPo ? [] : ["po:read"],
    metrics: [
      {
        label: "Total Suppliers",
        value: String(count),
        sublabel: `${verifiedCount} verified`,
        tone: "info",
      },
      {
        label: "Avg Performance Score",
        value: `${money2(avgScore)} / 100`,
        sublabel: `Avg quality ${money2(avgQuality)}%`,
        tone: avgScore.gte(80) ? "success" : "warning",
      },
      {
        label: "Avg On-Time Delivery",
        value: `${money2(avgOtd)}%`,
        sublabel: top ? `Top: ${top.tradeName || top.legalName}` : undefined,
      },
    ],
    columns,
    rows,
    suggestedFollowUps: [
      "Show my top five suppliers by purchase value.",
      "Which supplier offered the lowest landed cost?",
      "Identify unusual pricing or invoice discrepancies",
    ],
    generatedAt: new Date().toISOString(),
  };
}

async function handleGeneralSummary(
  tx: AppDatabase,
  user: SessionUser,
  query: string,
  currency: string
): Promise<CopilotQueryResult> {
  const departmentScoped = user.role === "DEPARTMENT_MANAGER";
  const explicitMissing = detectExplicitlyMentionedRestrictedDomains(query, user);

  // If the user explicitly asked about a domain they cannot access, refuse cleanly without leaking data
  if (explicitMissing.length > 0 && explicitMissing.length >= 1) {
    const requestedSingleRestrictedDomain =
      /\b(invoices?|approvals?|suppliers?|quotations?|quotes?|inventory|stock)\b/i.test(query);
    if (requestedSingleRestrictedDomain && explicitMissing.includes("invoices:read")) {
      return makeRbacRestrictedResponse({
        intent: "GENERAL_SUMMARY",
        title: "RBAC-Restricted Procurement Query",
        currency,
        departmentScoped,
        restrictedDomains: explicitMissing,
        role: user.role,
      });
    }
  }

  const restrictedDomains: PermissionKey[] = [...explicitMissing];
  const metrics: CopilotMetric[] = [];
  const rows: CopilotRow[] = [];
  const deptCond = buildDepartmentPoFilter(user);

  if (hasPermission(user.role, "requisitions:read")) {
    const prConds: SQL[] = [eq(requisitions.tenantId, user.tenantId)];
    if (deptCond) prConds.push(deptCond);

    const prRows = await tx
      .select({
        status: requisitions.status,
        estimatedTotal: requisitions.estimatedTotal,
      })
      .from(requisitions)
      .where(and(...prConds));

    let prSum = dec(0);
    for (const r of prRows) prSum = prSum.plus(dec(r.estimatedTotal));

    metrics.push({
      label: "Requisitions",
      value: String(prRows.length),
      sublabel: `Est. ${currency} ${money2(prSum)}`,
      tone: "info",
    });
    rows.push({
      domain: "Requisitions",
      recordCount: prRows.length,
      financialValue: money2(prSum),
      scope: departmentScoped ? "Department Scoped" : "Tenant Scoped",
      status: "AUTHORIZED",
    });
  } else if (!restrictedDomains.includes("requisitions:read")) {
    restrictedDomains.push("requisitions:read");
  }

  if (hasPermission(user.role, "approvals:read")) {
    const inbox = await listApprovalInbox(tx, user);
    let pendingAmt = dec(0);
    for (const item of inbox) pendingAmt = pendingAmt.plus(dec(item.amount));

    metrics.push({
      label: "Pending Approvals",
      value: String(inbox.length),
      sublabel: `${currency} ${money2(pendingAmt)}`,
      tone: inbox.length > 0 ? "warning" : "success",
    });
    rows.push({
      domain: "Approval Queue",
      recordCount: inbox.length,
      financialValue: money2(pendingAmt),
      scope: departmentScoped ? "Department Scoped" : "Role Queue",
      status: "AUTHORIZED",
    });
  } else if (!restrictedDomains.includes("approvals:read")) {
    restrictedDomains.push("approvals:read");
  }

  if (hasPermission(user.role, "po:read")) {
    const poConds: SQL[] = [
      eq(purchaseOrders.tenantId, user.tenantId),
      inArray(purchaseOrders.status, [...COMMITTED_PO_STATUSES]),
    ];
    if (deptCond) poConds.push(deptCond);

    const poRows = await tx
      .select({ totalAmount: purchaseOrders.totalAmount })
      .from(purchaseOrders)
      .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
      .where(and(...poConds));

    let poSum = dec(0);
    for (const r of poRows) poSum = poSum.plus(dec(r.totalAmount));

    metrics.push({
      label: "Committed POs",
      value: String(poRows.length),
      sublabel: `${currency} ${money2(poSum)}`,
      tone: "info",
    });
    rows.push({
      domain: "Purchase Orders",
      recordCount: poRows.length,
      financialValue: money2(poSum),
      scope: departmentScoped ? "Department Scoped" : "Tenant Scoped",
      status: "AUTHORIZED",
    });
  } else if (!restrictedDomains.includes("po:read")) {
    restrictedDomains.push("po:read");
  }

  if (hasPermission(user.role, "inventory:read")) {
    const alerts = await getReorderAlerts(tx, user.tenantId);
    let restockSum = dec(0);
    for (const a of alerts) restockSum = restockSum.plus(dec(a.estimatedRestockCost));

    metrics.push({
      label: "Reorder Alerts",
      value: String(alerts.length),
      sublabel: `Restock ${currency} ${money2(restockSum)}`,
      tone: alerts.length > 0 ? "danger" : "success",
    });
    rows.push({
      domain: "Inventory Reorder Alerts",
      recordCount: alerts.length,
      financialValue: money2(restockSum),
      scope: "Tenant Warehouses",
      status: "AUTHORIZED",
    });
  } else if (!restrictedDomains.includes("inventory:read")) {
    restrictedDomains.push("inventory:read");
  }

  if (hasPermission(user.role, "invoices:read")) {
    const invConds: SQL[] = [eq(invoices.tenantId, user.tenantId)];
    if (deptCond) invConds.push(deptCond);

    const invRows = await tx
      .select({
        status: invoices.status,
        totalAmount: invoices.totalAmount,
      })
      .from(invoices)
      .innerJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
      .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
      .where(and(...invConds));

    let invSum = dec(0);
    for (const r of invRows) {
      if (r.status !== "REJECTED") invSum = invSum.plus(dec(r.totalAmount));
    }

    metrics.push({
      label: "Invoices",
      value: String(invRows.length),
      sublabel: `${currency} ${money2(invSum)}`,
    });
    rows.push({
      domain: "Invoices",
      recordCount: invRows.length,
      financialValue: money2(invSum),
      scope: departmentScoped ? "Department Scoped" : "Tenant Scoped",
      status: "AUTHORIZED",
    });
  } else if (!restrictedDomains.includes("invoices:read")) {
    restrictedDomains.push("invoices:read");
  }

  const uniqueRestricted = Array.from(new Set(restrictedDomains));

  return {
    blocked: false,
    reason: null,
    canExecuteActions: false,
    intent: "GENERAL_SUMMARY",
    title: "Tenant Procurement Workspace Summary",
    answer: `Showing verified database metrics across ${rows.length} authorized domain(s) for your ${user.role} role${departmentScoped ? " (scoped to your assigned department)" : ""}.${uniqueRestricted.length > 0 ? ` Restricted domains omitted per RBAC: ${uniqueRestricted.join(", ")}.` : ""} Try a targeted question below for ranked tables and variance breakdowns.`,
    currency,
    departmentScoped,
    restrictedDomains: uniqueRestricted,
    metrics,
    columns: [
      { key: "domain", label: "Domain", format: "text" },
      { key: "recordCount", label: "Records", align: "right", format: "number" },
      { key: "financialValue", label: "Value", align: "right", format: "currency" },
      { key: "scope", label: "Scope", format: "text" },
      { key: "status", label: "Access", format: "status" },
    ],
    rows,
    suggestedFollowUps: STANDARD_FOLLOW_UPS,
    generatedAt: new Date().toISOString(),
  };
}

/**
 * Executes a tenant-scoped, RBAC-enforced, deterministic procurement Copilot query
 * inside an RLS-protected PostgreSQL transaction. Never executes autonomous mutations.
 */
export async function runCopilotQuery(
  tx: AppDatabase,
  user: SessionUser,
  query: string,
  meta: CopilotRequestMeta = {}
): Promise<CopilotQueryResult> {
  if (user.role === "SUPPLIER" || !hasPermission(user.role, "copilot:query")) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      "Forbidden: your role is not permitted to use the AI Procurement Copilot.",
      403
    );
  }

  const trimmedQuery = query.trim();
  if (!trimmedQuery) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Query text is required.", 400);
  }

  const [tenantRow] = await tx
    .select({ currency: tenants.currency })
    .from(tenants)
    .where(eq(tenants.id, user.tenantId));
  const currency = tenantRow?.currency ?? "INR";

  const safety = inspectPromptSafety(trimmedQuery);
  if (safety.blocked) {
    await recordAudit(tx, {
      tenantId: user.tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: "COPILOT_BLOCKED_PROMPT",
      entityType: "COPILOT",
      afterState: {
        reason: "SECURITY_POLICY_VIOLATION",
        matchedRule: safety.matchedRule ?? "SECURITY_POLICY",
        queryPreview: trimmedQuery.slice(0, 200),
        canExecuteActions: false,
      },
      ipAddress: meta.ipAddress ?? null,
      requestId: meta.requestId ?? null,
    });

    return {
      blocked: true,
      reason: "SECURITY_POLICY_VIOLATION",
      canExecuteActions: false,
      intent: "SECURITY_BLOCKED",
      title: "Security Policy Refusal",
      answer:
        safety.message ??
        "Request blocked by AI Procurement Copilot security policy. Prompt injection, cross-tenant queries, raw SQL, and autonomous purchase/payment commands are prohibited.",
      currency,
      departmentScoped: user.role === "DEPARTMENT_MANAGER",
      restrictedDomains: [],
      metrics: [
        {
          label: "Security Guard",
          value: "BLOCKED",
          sublabel: safety.matchedRule ?? "SECURITY_POLICY_VIOLATION",
          tone: "danger",
        },
        {
          label: "Execution Mode",
          value: "Read-Only",
          sublabel: "canExecuteActions: false",
        },
      ],
      columns: [],
      rows: [],
      suggestedFollowUps: STANDARD_FOLLOW_UPS,
      generatedAt: new Date().toISOString(),
    };
  }

  const intent = classifyIntent(trimmedQuery);
  let result: CopilotQueryResult;

  switch (intent) {
    case "TOP_SUPPLIERS":
      result = await handleTopSuppliers(tx, user, trimmedQuery, currency);
      break;
    case "LOWEST_LANDED_COST":
      result = await handleLowestLandedCost(tx, user, currency);
      break;
    case "PENDING_APPROVALS":
      result = await handlePendingApprovals(tx, user, currency);
      break;
    case "REORDER_ALERTS":
      result = await handleReorderAlerts(tx, user, currency);
      break;
    case "MONTHLY_EXPENSES":
      result = await handleMonthlyExpenses(tx, user, trimmedQuery, currency);
      break;
    case "PRICING_ANOMALIES":
      result = await handlePricingAnomalies(tx, user, currency);
      break;
    case "SUPPLIER_PERFORMANCE":
      result = await handleSupplierPerformance(tx, user, currency);
      break;
    default:
      result = await handleGeneralSummary(tx, user, trimmedQuery, currency);
      break;
  }

  await recordAudit(tx, {
    tenantId: user.tenantId,
    actorUserId: user.userId,
    actorRole: user.role,
    action: "COPILOT_QUERY",
    entityType: "COPILOT",
    afterState: {
      intent: result.intent,
      queryPreview: trimmedQuery.slice(0, 200),
      departmentScoped: result.departmentScoped,
      restrictedDomains: result.restrictedDomains,
      rowCount: result.rows.length,
      canExecuteActions: false,
    },
    ipAddress: meta.ipAddress ?? null,
    requestId: meta.requestId ?? null,
  });

  return result;
}
