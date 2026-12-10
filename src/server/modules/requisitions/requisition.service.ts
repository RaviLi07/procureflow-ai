import crypto from "node:crypto";
import { and, asc, desc, eq, ilike, inArray, lt, ne, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import type { SessionUser } from "@/lib/contracts/api";
import { ERROR_CODES, ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import { hasPermission } from "@/lib/contracts/rbac";
import { addMoney, cmpDecimal, dec, money, mulMoney, qty, subMoney, sumMoney } from "@/lib/decimal";
import { assertDepartmentScope } from "@/server/auth/guard";
import type { AppDatabase } from "@/server/db/client";
import {
  approvalSteps,
  approvalWorkflows,
  budgets,
  departments,
  documentRecords,
  memberships,
  productCategories,
  products,
  purchaseOrders,
  requisitionItems,
  requisitions,
  roles,
  users,
  warehouses,
} from "@/server/db/schema";
import { AppError } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";
import { generateNextDocNumber } from "@/server/modules/shared/doc-number";

export const requisitionLineItemInputSchema = z.object({
  productId: z.string().uuid(),
  description: z.string().trim().max(500).optional().nullable(),
  quantity: z.union([z.number(), z.string()]),
  unit: z.string().trim().min(1).max(30).optional(),
  estimatedUnitPrice: z.union([z.number(), z.string()]).optional().nullable(),
});

export const requisitionDocumentInputSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(1).max(120).default("application/octet-stream"),
  fileSizeBytes: z.coerce.number().int().min(0).max(100 * 1024 * 1024),
  sha256Checksum: z.string().trim().min(8).max(128).optional(),
  storageKey: z.string().trim().min(1).max(500).optional(),
});

export const createRequisitionSchema = z.object({
  title: z.string().trim().min(2).max(200),
  departmentId: z.string().uuid(),
  warehouseId: z.string().uuid(),
  categoryId: z.string().uuid().optional().nullable(),
  budgetId: z.string().uuid().optional().nullable(),
  justification: z.string().trim().max(2000).optional().nullable(),
  requiredDeliveryDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "requiredDeliveryDate must be YYYY-MM-DD"),
  currency: z.string().trim().length(3).optional(),
  items: z.array(requisitionLineItemInputSchema).min(1, "At least one line item is required."),
  documents: z.array(requisitionDocumentInputSchema).max(20).optional(),
});

export const updateRequisitionSchema = z.object({
  title: z.string().trim().min(2).max(200).optional(),
  departmentId: z.string().uuid().optional(),
  warehouseId: z.string().uuid().optional(),
  categoryId: z.string().uuid().optional().nullable(),
  budgetId: z.string().uuid().optional().nullable(),
  justification: z.string().trim().max(2000).optional().nullable(),
  requiredDeliveryDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "requiredDeliveryDate must be YYYY-MM-DD")
    .optional(),
  currency: z.string().trim().length(3).optional(),
  items: z.array(requisitionLineItemInputSchema).min(1).optional(),
  documents: z.array(requisitionDocumentInputSchema).max(20).optional(),
});

export const approvalDecisionSchema = z.object({
  decision: z.enum(["APPROVED", "REJECTED", "REVISION_REQUESTED"]),
  comments: z.string().trim().max(1000).optional().nullable(),
});

export const workflowStepConfigSchema = z.object({
  stepOrder: z.coerce.number().int().min(1).max(50),
  roleKey: z.enum(ROLE_KEYS),
  approverUserId: z.string().uuid().optional().nullable(),
  mandatory: z.boolean().default(true),
});

export const createApprovalWorkflowSchema = z.object({
  name: z.string().trim().min(2).max(150),
  departmentId: z.string().uuid().optional().nullable(),
  categoryId: z.string().uuid().optional().nullable(),
  minAmount: z.union([z.number(), z.string()]).default("0"),
  maxAmount: z.union([z.number(), z.string()]).optional().nullable(),
  stepsConfig: z.array(workflowStepConfigSchema).min(1, "At least one approval step is required."),
  priority: z.coerce.number().int().min(1).max(10000).default(100),
  isActive: z.boolean().default(true),
});

export const updateApprovalWorkflowSchema = z.object({
  id: z.string().uuid(),
  name: z.string().trim().min(2).max(150).optional(),
  departmentId: z.string().uuid().optional().nullable(),
  categoryId: z.string().uuid().optional().nullable(),
  minAmount: z.union([z.number(), z.string()]).optional(),
  maxAmount: z.union([z.number(), z.string()]).optional().nullable(),
  stepsConfig: z.array(workflowStepConfigSchema).min(1).optional(),
  priority: z.coerce.number().int().min(1).max(10000).optional(),
  isActive: z.boolean().optional(),
});

export interface ListRequisitionsParams {
  page: number;
  pageSize: number;
  search?: string;
  status?: string | null;
  departmentId?: string | null;
}

interface ComputedLineItem {
  lineNumber: number;
  productId: string;
  description: string | null;
  quantity: string;
  unit: string;
  estimatedUnitPrice: string;
  estimatedLineTotal: string;
}

function computeBudgetAvailable(budget: {
  allocatedAmount: string;
  reservedAmount: string;
  spentAmount: string;
}): string {
  return subMoney(budget.allocatedAmount, addMoney(budget.reservedAmount, budget.spentAmount));
}

async function computeRequisitionLines(
  tx: AppDatabase,
  tenantId: string,
  itemsInput: z.infer<typeof requisitionLineItemInputSchema>[]
): Promise<{ computedItems: ComputedLineItem[]; estimatedTotal: string; itemCategoryIds: Set<string> }> {
  const uniqueProductIds = Array.from(new Set(itemsInput.map((i) => i.productId)));
  const productRows = await tx
    .select()
    .from(products)
    .where(and(eq(products.tenantId, tenantId), inArray(products.id, uniqueProductIds)));

  const productMap = new Map(productRows.map((p) => [p.id, p]));
  const itemCategoryIds = new Set<string>();

  const computedItems: ComputedLineItem[] = itemsInput.map((item, idx) => {
    const product = productMap.get(item.productId);
    if (!product) {
      throw new AppError(
        ERROR_CODES.NOT_FOUND,
        `Product ${item.productId} not found in this organization.`,
        404
      );
    }

    itemCategoryIds.add(product.categoryId);

    const parsedQty = qty(item.quantity);
    if (cmpDecimal(parsedQty, 0) <= 0) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        `Line item ${idx + 1} quantity must be greater than zero.`,
        400
      );
    }

    const rawPrice =
      item.estimatedUnitPrice !== undefined &&
      item.estimatedUnitPrice !== null &&
      String(item.estimatedUnitPrice).trim() !== ""
        ? item.estimatedUnitPrice
        : product.standardUnitCost;

    const unitPrice = money(rawPrice);
    if (cmpDecimal(unitPrice, 0) < 0) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        `Line item ${idx + 1} unit price cannot be negative.`,
        400
      );
    }

    const lineTotal = mulMoney(parsedQty, unitPrice);

    return {
      lineNumber: idx + 1,
      productId: product.id,
      description: item.description?.trim() || product.description || product.name,
      quantity: parsedQty,
      unit: (item.unit?.trim() || product.unitOfMeasure).toUpperCase(),
      estimatedUnitPrice: unitPrice,
      estimatedLineTotal: lineTotal,
    };
  });

  const estimatedTotal = sumMoney(computedItems.map((i) => i.estimatedLineTotal));
  return { computedItems, estimatedTotal, itemCategoryIds };
}

async function attachDocumentRecords(
  tx: AppDatabase,
  tenantId: string,
  userId: string,
  requisitionId: string,
  docs: z.infer<typeof requisitionDocumentInputSchema>[] | undefined
): Promise<void> {
  if (!docs || docs.length === 0) return;

  await tx.insert(documentRecords).values(
    docs.map((doc, idx) => {
      const safeName = doc.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const checksum =
        doc.sha256Checksum ??
        crypto
          .createHash("sha256")
          .update(`${tenantId}:${requisitionId}:${idx}:${doc.fileName}:${doc.fileSizeBytes}`)
          .digest("hex");
      const storageKey =
        doc.storageKey ?? `tenants/${tenantId}/requisitions/${requisitionId}/${Date.now()}-${safeName}`;

      return {
        tenantId,
        entityType: "REQUISITION",
        entityId: requisitionId,
        fileName: doc.fileName,
        mimeType: doc.mimeType,
        fileSizeBytes: doc.fileSizeBytes,
        sha256Checksum: checksum,
        storageKey,
        uploadedBy: userId,
      };
    })
  );
}

async function validateReferences(
  tx: AppDatabase,
  tenantId: string,
  refs: {
    departmentId: string;
    warehouseId: string;
    categoryId?: string | null;
    budgetId?: string | null;
  }
) {
  const [dept] = await tx
    .select()
    .from(departments)
    .where(and(eq(departments.id, refs.departmentId), eq(departments.tenantId, tenantId)));
  if (!dept) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Department not found in this organization.", 404);
  }

  const [wh] = await tx
    .select()
    .from(warehouses)
    .where(and(eq(warehouses.id, refs.warehouseId), eq(warehouses.tenantId, tenantId)));
  if (!wh) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Warehouse not found in this organization.", 404);
  }

  if (refs.categoryId) {
    const [cat] = await tx
      .select({ id: productCategories.id })
      .from(productCategories)
      .where(and(eq(productCategories.id, refs.categoryId), eq(productCategories.tenantId, tenantId)));
    if (!cat) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Product category not found in this organization.", 404);
    }
  }

  if (refs.budgetId) {
    const [b] = await tx
      .select()
      .from(budgets)
      .where(and(eq(budgets.id, refs.budgetId), eq(budgets.tenantId, tenantId)));
    if (!b) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Budget ledger not found in this organization.", 404);
    }
    if (b.departmentId !== refs.departmentId) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Selected budget does not belong to the chosen department.",
        400
      );
    }
  }
}

async function matchAndReserveBudget(
  tx: AppDatabase,
  tenantId: string,
  pr: typeof requisitions.$inferSelect
): Promise<typeof budgets.$inferSelect> {
  let candidateBudget: typeof budgets.$inferSelect | undefined;

  if (pr.budgetId) {
    const [explicit] = await tx
      .select()
      .from(budgets)
      .where(and(eq(budgets.id, pr.budgetId), eq(budgets.tenantId, tenantId)))
      .for("update");
    if (!explicit) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Linked budget ledger not found.", 404);
    }
    if (explicit.departmentId !== pr.departmentId) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Linked budget does not match requisition department.",
        400
      );
    }
    candidateBudget = explicit;
  } else {
    const deptBudgets = await tx
      .select()
      .from(budgets)
      .where(and(eq(budgets.tenantId, tenantId), eq(budgets.departmentId, pr.departmentId)))
      .orderBy(desc(budgets.createdAt))
      .for("update");

    if (deptBudgets.length === 0) {
      throw new AppError(
        ERROR_CODES.BUDGET_EXCEEDED,
        "No active budget ledger found for this department.",
        422
      );
    }

    // Prefer category-specific budget if PR has categoryId, otherwise department-wide (categoryId IS NULL)
    if (pr.categoryId) {
      candidateBudget =
        deptBudgets.find((b) => b.categoryId === pr.categoryId) ??
        deptBudgets.find((b) => b.categoryId === null) ??
        deptBudgets[0];
    } else {
      candidateBudget = deptBudgets.find((b) => b.categoryId === null) ?? deptBudgets[0];
    }
  }

  const available = computeBudgetAvailable(candidateBudget);
  if (cmpDecimal(available, pr.estimatedTotal) < 0) {
    throw new AppError(
      ERROR_CODES.BUDGET_EXCEEDED,
      `Insufficient department budget. Available: ${available}, Required: ${pr.estimatedTotal}.`,
      422,
      {
        budgetId: candidateBudget.id,
        fiscalYear: candidateBudget.fiscalYear,
        allocatedAmount: candidateBudget.allocatedAmount,
        reservedAmount: candidateBudget.reservedAmount,
        spentAmount: candidateBudget.spentAmount,
        availableAmount: available,
        requestedAmount: pr.estimatedTotal,
      }
    );
  }

  const nextReserved = addMoney(candidateBudget.reservedAmount, pr.estimatedTotal);
  const [updatedBudget] = await tx
    .update(budgets)
    .set({
      reservedAmount: nextReserved,
      updatedAt: new Date(),
    })
    .where(and(eq(budgets.id, candidateBudget.id), eq(budgets.tenantId, tenantId)))
    .returning();

  return updatedBudget;
}

async function releaseReservedBudget(
  tx: AppDatabase,
  tenantId: string,
  budgetId: string | null,
  amount: string
): Promise<void> {
  if (!budgetId) return;
  const [budget] = await tx
    .select()
    .from(budgets)
    .where(and(eq(budgets.id, budgetId), eq(budgets.tenantId, tenantId)))
    .for("update");
  if (!budget) return;

  const remaining = subMoney(budget.reservedAmount, amount);
  const clamped = cmpDecimal(remaining, 0) < 0 ? money(0) : remaining;

  await tx
    .update(budgets)
    .set({
      reservedAmount: clamped,
      updatedAt: new Date(),
    })
    .where(and(eq(budgets.id, budget.id), eq(budgets.tenantId, tenantId)));
}

async function matchWorkflowAndCreateSteps(
  tx: AppDatabase,
  tenantId: string,
  pr: typeof requisitions.$inferSelect,
  itemCategoryIds: Set<string>
): Promise<{ workflowId: string | null; steps: Array<typeof approvalSteps.$inferSelect> }> {
  const workflows = await tx
    .select()
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.tenantId, tenantId), eq(approvalWorkflows.isActive, true)))
    .orderBy(asc(approvalWorkflows.priority), asc(approvalWorkflows.createdAt));

  const matching = workflows.filter((wf) => {
    if (cmpDecimal(pr.estimatedTotal, wf.minAmount) < 0) return false;
    if (wf.maxAmount !== null && cmpDecimal(pr.estimatedTotal, wf.maxAmount) > 0) return false;
    if (wf.departmentId !== null && wf.departmentId !== pr.departmentId) return false;
    if (wf.categoryId !== null) {
      if (pr.categoryId) {
        if (wf.categoryId !== pr.categoryId) return false;
      } else if (!itemCategoryIds.has(wf.categoryId)) {
        return false;
      }
    }
    return wf.stepsConfig && wf.stepsConfig.length > 0;
  });

  // Sort by priority ASC, then specificity DESC (dept+cat constraints)
  matching.sort((a, b) => {
    if (a.priority !== b.priority) return a.priority - b.priority;
    const specA = (a.departmentId ? 1 : 0) + (a.categoryId ? 1 : 0);
    const specB = (b.departmentId ? 1 : 0) + (b.categoryId ? 1 : 0);
    return specB - specA;
  });

  const matched = matching[0] ?? null;

  const stepsSpec = matched
    ? [...matched.stepsConfig].sort((a, b) => a.stepOrder - b.stepOrder)
    : [{ stepOrder: 1, roleKey: "DEPARTMENT_MANAGER", approverUserId: null, mandatory: true }];

  const insertedSteps = await tx
    .insert(approvalSteps)
    .values(
      stepsSpec.map((s) => ({
        tenantId,
        entityType: "REQUISITION",
        entityId: pr.id,
        workflowId: matched?.id ?? null,
        stepOrder: s.stepOrder,
        requiredRoleKey: s.roleKey,
        assignedApproverId: s.approverUserId ?? null,
        status: "PENDING",
      }))
    )
    .returning();

  return {
    workflowId: matched?.id ?? null,
    steps: insertedSteps,
  };
}

async function resolveApproverUserIdsForStep(
  tx: AppDatabase,
  tenantId: string,
  step: typeof approvalSteps.$inferSelect,
  departmentId: string | null
): Promise<string[]> {
  if (step.assignedApproverId) {
    return [step.assignedApproverId];
  }

  const roleMembers = await tx
    .select({
      userId: memberships.userId,
      departmentId: memberships.departmentId,
    })
    .from(memberships)
    .innerJoin(roles, eq(memberships.roleId, roles.id))
    .where(
      and(
        eq(memberships.tenantId, tenantId),
        eq(memberships.status, "ACTIVE"),
        eq(roles.key, step.requiredRoleKey)
      )
    );

  if (step.requiredRoleKey === "DEPARTMENT_MANAGER" && departmentId) {
    const [dept] = await tx
      .select({ managerUserId: departments.managerUserId })
      .from(departments)
      .where(and(eq(departments.id, departmentId), eq(departments.tenantId, tenantId)));

    // Prefer the explicitly designated department manager so only the assigned approver is notified
    if (dept?.managerUserId) {
      return [dept.managerUserId];
    }

    const matchingDeptUsers = roleMembers
      .filter((m) => m.departmentId === departmentId)
      .map((m) => m.userId);
    if (matchingDeptUsers.length > 0) {
      return Array.from(new Set(matchingDeptUsers));
    }

    // Fallback: notify COMPANY_ADMIN / PROCUREMENT_MANAGER if no manager assigned to dept
    const fallbackUsers = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .innerJoin(roles, eq(memberships.roleId, roles.id))
      .where(
        and(
          eq(memberships.tenantId, tenantId),
          eq(memberships.status, "ACTIVE"),
          inArray(roles.key, ["PROCUREMENT_MANAGER", "COMPANY_ADMIN"])
        )
      );
    return fallbackUsers.map((u) => u.userId);
  }

  if (roleMembers.length > 0) {
    return roleMembers.map((m) => m.userId);
  }

  // Fallback to COMPANY_ADMIN if no user holds that role yet
  const admins = await tx
    .select({ userId: memberships.userId })
    .from(memberships)
    .innerJoin(roles, eq(memberships.roleId, roles.id))
    .where(
      and(
        eq(memberships.tenantId, tenantId),
        eq(memberships.status, "ACTIVE"),
        eq(roles.key, "COMPANY_ADMIN")
      )
    );
  return admins.map((a) => a.userId);
}

export async function listRequisitions(
  tx: AppDatabase,
  user: SessionUser,
  params: ListRequisitionsParams
) {
  if (params.departmentId) {
    assertDepartmentScope(user, params.departmentId);
  }

  const conditions: SQL[] = [eq(requisitions.tenantId, user.tenantId)];

  if (user.role === "DEPARTMENT_MANAGER" && user.departmentId) {
    conditions.push(eq(requisitions.departmentId, user.departmentId));
  } else if (params.departmentId) {
    conditions.push(eq(requisitions.departmentId, params.departmentId));
  }

  if (params.status) {
    conditions.push(eq(requisitions.status, params.status));
  }

  if (params.search) {
    const cond = or(
      ilike(requisitions.prNumber, `%${params.search}%`),
      ilike(requisitions.title, `%${params.search}%`),
      ilike(requisitions.justification, `%${params.search}%`)
    );
    if (cond) conditions.push(cond);
  }

  const whereClause = and(...conditions);

  const [{ count: total }] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(requisitions)
    .where(whereClause);

  const rows = await tx
    .select({
      id: requisitions.id,
      tenantId: requisitions.tenantId,
      prNumber: requisitions.prNumber,
      revisionNumber: requisitions.revisionNumber,
      requesterId: requisitions.requesterId,
      requesterName: users.fullName,
      requesterEmail: users.email,
      departmentId: requisitions.departmentId,
      departmentCode: departments.code,
      departmentName: departments.name,
      warehouseId: requisitions.warehouseId,
      warehouseName: warehouses.name,
      categoryId: requisitions.categoryId,
      categoryName: productCategories.name,
      title: requisitions.title,
      justification: requisitions.justification,
      requiredDeliveryDate: requisitions.requiredDeliveryDate,
      currency: requisitions.currency,
      estimatedTotal: requisitions.estimatedTotal,
      status: requisitions.status,
      budgetId: requisitions.budgetId,
      submittedAt: requisitions.submittedAt,
      approvedAt: requisitions.approvedAt,
      createdAt: requisitions.createdAt,
      updatedAt: requisitions.updatedAt,
    })
    .from(requisitions)
    .innerJoin(users, eq(requisitions.requesterId, users.id))
    .innerJoin(departments, eq(requisitions.departmentId, departments.id))
    .innerJoin(warehouses, eq(requisitions.warehouseId, warehouses.id))
    .leftJoin(productCategories, eq(requisitions.categoryId, productCategories.id))
    .where(whereClause)
    .orderBy(desc(requisitions.createdAt))
    .limit(params.pageSize)
    .offset((params.page - 1) * params.pageSize);

  return { items: rows, total };
}

export async function getRequisitionById(
  tx: AppDatabase,
  user: SessionUser,
  requisitionId: string
) {
  const [pr] = await tx
    .select({
      id: requisitions.id,
      tenantId: requisitions.tenantId,
      prNumber: requisitions.prNumber,
      revisionNumber: requisitions.revisionNumber,
      requesterId: requisitions.requesterId,
      requesterName: users.fullName,
      requesterEmail: users.email,
      departmentId: requisitions.departmentId,
      departmentCode: departments.code,
      departmentName: departments.name,
      warehouseId: requisitions.warehouseId,
      warehouseCode: warehouses.code,
      warehouseName: warehouses.name,
      categoryId: requisitions.categoryId,
      categoryName: productCategories.name,
      title: requisitions.title,
      justification: requisitions.justification,
      requiredDeliveryDate: requisitions.requiredDeliveryDate,
      currency: requisitions.currency,
      estimatedTotal: requisitions.estimatedTotal,
      status: requisitions.status,
      budgetId: requisitions.budgetId,
      submittedAt: requisitions.submittedAt,
      approvedAt: requisitions.approvedAt,
      createdAt: requisitions.createdAt,
      updatedAt: requisitions.updatedAt,
    })
    .from(requisitions)
    .innerJoin(users, eq(requisitions.requesterId, users.id))
    .innerJoin(departments, eq(requisitions.departmentId, departments.id))
    .innerJoin(warehouses, eq(requisitions.warehouseId, warehouses.id))
    .leftJoin(productCategories, eq(requisitions.categoryId, productCategories.id))
    .where(and(eq(requisitions.id, requisitionId), eq(requisitions.tenantId, user.tenantId)));

  if (!pr) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase requisition not found.", 404);
  }

  assertDepartmentScope(user, pr.departmentId);

  const items = await tx
    .select({
      id: requisitionItems.id,
      lineNumber: requisitionItems.lineNumber,
      productId: requisitionItems.productId,
      productSku: products.sku,
      productName: products.name,
      productCategoryId: products.categoryId,
      description: requisitionItems.description,
      quantity: requisitionItems.quantity,
      unit: requisitionItems.unit,
      estimatedUnitPrice: requisitionItems.estimatedUnitPrice,
      estimatedLineTotal: requisitionItems.estimatedLineTotal,
      createdAt: requisitionItems.createdAt,
    })
    .from(requisitionItems)
    .innerJoin(products, eq(requisitionItems.productId, products.id))
    .where(
      and(
        eq(requisitionItems.tenantId, user.tenantId),
        eq(requisitionItems.requisitionId, pr.id)
      )
    )
    .orderBy(asc(requisitionItems.lineNumber));

  const rawSteps = await tx
    .select({
      id: approvalSteps.id,
      entityType: approvalSteps.entityType,
      entityId: approvalSteps.entityId,
      workflowId: approvalSteps.workflowId,
      workflowName: approvalWorkflows.name,
      stepOrder: approvalSteps.stepOrder,
      requiredRoleKey: approvalSteps.requiredRoleKey,
      assignedApproverId: approvalSteps.assignedApproverId,
      actedByUserId: approvalSteps.actedByUserId,
      status: approvalSteps.status,
      comments: approvalSteps.comments,
      actedAt: approvalSteps.actedAt,
      createdAt: approvalSteps.createdAt,
    })
    .from(approvalSteps)
    .leftJoin(approvalWorkflows, eq(approvalSteps.workflowId, approvalWorkflows.id))
    .where(
      and(
        eq(approvalSteps.tenantId, user.tenantId),
        eq(approvalSteps.entityType, "REQUISITION"),
        eq(approvalSteps.entityId, pr.id)
      )
    )
    .orderBy(asc(approvalSteps.createdAt), asc(approvalSteps.stepOrder));

  const userIds = Array.from(
    new Set(
      rawSteps
        .flatMap((s) => [s.assignedApproverId, s.actedByUserId])
        .filter((v): v is string => Boolean(v))
    )
  );
  const userLookup = new Map<string, { fullName: string; email: string }>();
  if (userIds.length > 0) {
    const userRows = await tx
      .select({ id: users.id, fullName: users.fullName, email: users.email })
      .from(users)
      .where(inArray(users.id, userIds));
    for (const u of userRows) {
      userLookup.set(u.id, { fullName: u.fullName, email: u.email });
    }
  }

  const enrichedSteps = rawSteps.map((s) => ({
    ...s,
    assignedApproverName: s.assignedApproverId ? userLookup.get(s.assignedApproverId)?.fullName ?? null : null,
    actedByName: s.actedByUserId ? userLookup.get(s.actedByUserId)?.fullName ?? null : null,
    actedByEmail: s.actedByUserId ? userLookup.get(s.actedByUserId)?.email ?? null : null,
  }));

  let budget: (typeof budgets.$inferSelect & { availableAmount: string }) | null = null;
  if (pr.budgetId) {
    const [b] = await tx
      .select()
      .from(budgets)
      .where(and(eq(budgets.id, pr.budgetId), eq(budgets.tenantId, user.tenantId)));
    if (b) {
      budget = {
        ...b,
        availableAmount: computeBudgetAvailable(b),
      };
    }
  }

  const documents = await tx
    .select()
    .from(documentRecords)
    .where(
      and(
        eq(documentRecords.tenantId, user.tenantId),
        eq(documentRecords.entityType, "REQUISITION"),
        eq(documentRecords.entityId, pr.id)
      )
    )
    .orderBy(asc(documentRecords.createdAt));

  return {
    ...pr,
    items,
    approvalSteps: enrichedSteps,
    budget,
    documents,
  };
}

export async function createRequisition(
  tx: AppDatabase,
  user: SessionUser,
  input: z.infer<typeof createRequisitionSchema>,
  meta: { ipAddress?: string | null; requestId: string }
) {
  assertDepartmentScope(user, input.departmentId);

  await validateReferences(tx, user.tenantId, {
    departmentId: input.departmentId,
    warehouseId: input.warehouseId,
    categoryId: input.categoryId,
    budgetId: input.budgetId,
  });

  const { computedItems, estimatedTotal } = await computeRequisitionLines(
    tx,
    user.tenantId,
    input.items
  );

  const prNumber = await generateNextDocNumber(
    tx,
    user.tenantId,
    "PR",
    "requisitions",
    "pr_number"
  );

  const [created] = await tx
    .insert(requisitions)
    .values({
      tenantId: user.tenantId,
      prNumber,
      revisionNumber: 1,
      requesterId: user.userId,
      departmentId: input.departmentId,
      warehouseId: input.warehouseId,
      categoryId: input.categoryId ?? null,
      budgetId: input.budgetId ?? null,
      title: input.title,
      justification: input.justification ?? null,
      requiredDeliveryDate: input.requiredDeliveryDate,
      currency: (input.currency ?? "INR").toUpperCase(),
      estimatedTotal,
      status: "DRAFT",
    })
    .returning();

  await tx.insert(requisitionItems).values(
    computedItems.map((item) => ({
      tenantId: user.tenantId,
      requisitionId: created.id,
      ...item,
    }))
  );

  await attachDocumentRecords(tx, user.tenantId, user.userId, created.id, input.documents);

  await recordAudit(tx, {
    tenantId: user.tenantId,
    actorUserId: user.userId,
    actorRole: user.role,
    action: "REQUISITION_CREATED",
    entityType: "REQUISITION",
    entityId: created.id,
    afterState: {
      prNumber: created.prNumber,
      status: created.status,
      departmentId: created.departmentId,
      estimatedTotal: created.estimatedTotal,
      itemCount: computedItems.length,
    },
    ipAddress: meta.ipAddress ?? null,
    requestId: meta.requestId,
  });

  return getRequisitionById(tx, user, created.id);
}

export async function updateRequisition(
  tx: AppDatabase,
  user: SessionUser,
  requisitionId: string,
  input: z.infer<typeof updateRequisitionSchema>,
  meta: { ipAddress?: string | null; requestId: string }
) {
  const [existing] = await tx
    .select()
    .from(requisitions)
    .where(and(eq(requisitions.id, requisitionId), eq(requisitions.tenantId, user.tenantId)));

  if (!existing) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase requisition not found.", 404);
  }

  assertDepartmentScope(user, existing.departmentId);

  if (existing.status !== "DRAFT" && existing.status !== "REVISION_REQUESTED") {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Requisition in status '${existing.status}' cannot be edited. Only DRAFT or REVISION_REQUESTED requisitions can be updated.`,
      422
    );
  }

  const nextDepartmentId = input.departmentId ?? existing.departmentId;
  const nextWarehouseId = input.warehouseId ?? existing.warehouseId;
  const nextCategoryId =
    input.categoryId !== undefined ? input.categoryId : existing.categoryId;
  const nextBudgetId = input.budgetId !== undefined ? input.budgetId : existing.budgetId;

  assertDepartmentScope(user, nextDepartmentId);

  await validateReferences(tx, user.tenantId, {
    departmentId: nextDepartmentId,
    warehouseId: nextWarehouseId,
    categoryId: nextCategoryId,
    budgetId: nextBudgetId,
  });

  let nextEstimatedTotal = existing.estimatedTotal;

  if (input.items) {
    const { computedItems, estimatedTotal } = await computeRequisitionLines(
      tx,
      user.tenantId,
      input.items
    );
    nextEstimatedTotal = estimatedTotal;

    await tx
      .delete(requisitionItems)
      .where(
        and(
          eq(requisitionItems.tenantId, user.tenantId),
          eq(requisitionItems.requisitionId, existing.id)
        )
      );

    await tx.insert(requisitionItems).values(
      computedItems.map((item) => ({
        tenantId: user.tenantId,
        requisitionId: existing.id,
        ...item,
      }))
    );
  }

  if (input.documents && input.documents.length > 0) {
    await attachDocumentRecords(tx, user.tenantId, user.userId, existing.id, input.documents);
  }

  const [updated] = await tx
    .update(requisitions)
    .set({
      ...(input.title !== undefined ? { title: input.title } : {}),
      departmentId: nextDepartmentId,
      warehouseId: nextWarehouseId,
      categoryId: nextCategoryId,
      budgetId: nextBudgetId,
      ...(input.justification !== undefined ? { justification: input.justification } : {}),
      ...(input.requiredDeliveryDate !== undefined
        ? { requiredDeliveryDate: input.requiredDeliveryDate }
        : {}),
      ...(input.currency !== undefined ? { currency: input.currency.toUpperCase() } : {}),
      estimatedTotal: nextEstimatedTotal,
      updatedAt: new Date(),
    })
    .where(and(eq(requisitions.id, existing.id), eq(requisitions.tenantId, user.tenantId)))
    .returning();

  await recordAudit(tx, {
    tenantId: user.tenantId,
    actorUserId: user.userId,
    actorRole: user.role,
    action: "REQUISITION_UPDATED",
    entityType: "REQUISITION",
    entityId: existing.id,
    beforeState: {
      title: existing.title,
      departmentId: existing.departmentId,
      estimatedTotal: existing.estimatedTotal,
      status: existing.status,
    },
    afterState: {
      title: updated.title,
      departmentId: updated.departmentId,
      estimatedTotal: updated.estimatedTotal,
      status: updated.status,
    },
    ipAddress: meta.ipAddress ?? null,
    requestId: meta.requestId,
  });

  return getRequisitionById(tx, user, existing.id);
}

export async function submitRequisition(
  tx: AppDatabase,
  user: SessionUser,
  requisitionId: string,
  meta: { ipAddress?: string | null; requestId: string }
) {
  const [pr] = await tx
    .select()
    .from(requisitions)
    .where(and(eq(requisitions.id, requisitionId), eq(requisitions.tenantId, user.tenantId)))
    .for("update");

  if (!pr) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase requisition not found.", 404);
  }

  assertDepartmentScope(user, pr.departmentId);

  if (pr.status !== "DRAFT") {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      pr.status === "REVISION_REQUESTED"
        ? "Requisition requires revision; use the resubmit endpoint."
        : `Cannot submit requisition from status '${pr.status}'.`,
      422
    );
  }

  const itemRows = await tx
    .select({
      id: requisitionItems.id,
      productCategoryId: products.categoryId,
    })
    .from(requisitionItems)
    .innerJoin(products, eq(requisitionItems.productId, products.id))
    .where(
      and(
        eq(requisitionItems.tenantId, user.tenantId),
        eq(requisitionItems.requisitionId, pr.id)
      )
    );

  if (itemRows.length === 0) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Requisition must contain at least one line item before submission.",
      400
    );
  }

  const itemCategoryIds = new Set(itemRows.map((r) => r.productCategoryId));

  // Validate & reserve budget atomically
  const reservedBudget = await matchAndReserveBudget(tx, user.tenantId, pr);

  // Match workflow and generate approval steps
  const { workflowId, steps } = await matchWorkflowAndCreateSteps(
    tx,
    user.tenantId,
    pr,
    itemCategoryIds
  );

  const now = new Date();
  const [updatedPr] = await tx
    .update(requisitions)
    .set({
      status: "PENDING_APPROVAL",
      budgetId: reservedBudget.id,
      submittedAt: now,
      updatedAt: now,
    })
    .where(and(eq(requisitions.id, pr.id), eq(requisitions.tenantId, user.tenantId)))
    .returning();

  const firstStep = steps.sort((a, b) => a.stepOrder - b.stepOrder)[0];
  if (firstStep) {
    const approverIds = await resolveApproverUserIdsForStep(
      tx,
      user.tenantId,
      firstStep,
      pr.departmentId
    );
    await createNotifications(tx, {
      tenantId: user.tenantId,
      userIds: approverIds,
      title: `Approval Required: ${pr.prNumber}`,
      message: `${pr.title} (${pr.currency} ${dec(pr.estimatedTotal).toFixed(2)}) requires your Step ${firstStep.stepOrder} approval.`,
      type: "APPROVAL_REQUIRED",
      entityType: "REQUISITION",
      entityId: pr.id,
    });
  }

  await recordAudit(tx, {
    tenantId: user.tenantId,
    actorUserId: user.userId,
    actorRole: user.role,
    action: "REQUISITION_SUBMITTED",
    entityType: "REQUISITION",
    entityId: pr.id,
    beforeState: {
      status: pr.status,
      budgetId: pr.budgetId,
    },
    afterState: {
      status: updatedPr.status,
      budgetId: reservedBudget.id,
      reservedBudgetAmount: pr.estimatedTotal,
      workflowId,
      approvalStepCount: steps.length,
    },
    ipAddress: meta.ipAddress ?? null,
    requestId: meta.requestId,
  });

  return getRequisitionById(tx, user, pr.id);
}

export async function resubmitRequisition(
  tx: AppDatabase,
  user: SessionUser,
  requisitionId: string,
  meta: { ipAddress?: string | null; requestId: string }
) {
  const [pr] = await tx
    .select()
    .from(requisitions)
    .where(and(eq(requisitions.id, requisitionId), eq(requisitions.tenantId, user.tenantId)))
    .for("update");

  if (!pr) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase requisition not found.", 404);
  }

  assertDepartmentScope(user, pr.departmentId);

  if (pr.status !== "REVISION_REQUESTED") {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Only REVISION_REQUESTED requisitions can be resubmitted (current status: '${pr.status}').`,
      422
    );
  }

  const itemRows = await tx
    .select({
      id: requisitionItems.id,
      productCategoryId: products.categoryId,
    })
    .from(requisitionItems)
    .innerJoin(products, eq(requisitionItems.productId, products.id))
    .where(
      and(
        eq(requisitionItems.tenantId, user.tenantId),
        eq(requisitionItems.requisitionId, pr.id)
      )
    );

  if (itemRows.length === 0) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "Requisition must contain at least one line item before resubmission.",
      400
    );
  }

  const itemCategoryIds = new Set(itemRows.map((r) => r.productCategoryId));

  // Ensure any lingering PENDING steps from prior cycles are marked SKIPPED while preserving history
  await tx
    .update(approvalSteps)
    .set({ status: "SKIPPED" })
    .where(
      and(
        eq(approvalSteps.tenantId, user.tenantId),
        eq(approvalSteps.entityType, "REQUISITION"),
        eq(approvalSteps.entityId, pr.id),
        eq(approvalSteps.status, "PENDING")
      )
    );

  // Re-validate and reserve budget for current estimatedTotal
  const reservedBudget = await matchAndReserveBudget(tx, user.tenantId, pr);

  // Re-match workflow and create fresh approval steps
  const { workflowId, steps } = await matchWorkflowAndCreateSteps(
    tx,
    user.tenantId,
    pr,
    itemCategoryIds
  );

  const nextRevision = pr.revisionNumber + 1;
  const now = new Date();

  const [updatedPr] = await tx
    .update(requisitions)
    .set({
      revisionNumber: nextRevision,
      status: "PENDING_APPROVAL",
      budgetId: reservedBudget.id,
      submittedAt: now,
      updatedAt: now,
    })
    .where(and(eq(requisitions.id, pr.id), eq(requisitions.tenantId, user.tenantId)))
    .returning();

  const firstStep = steps.sort((a, b) => a.stepOrder - b.stepOrder)[0];
  if (firstStep) {
    const approverIds = await resolveApproverUserIdsForStep(
      tx,
      user.tenantId,
      firstStep,
      pr.departmentId
    );
    await createNotifications(tx, {
      tenantId: user.tenantId,
      userIds: approverIds,
      title: `Resubmitted PR Approval Required: ${pr.prNumber} (Rev ${nextRevision})`,
      message: `${pr.title} (${pr.currency} ${dec(pr.estimatedTotal).toFixed(2)}) has been revised and resubmitted for approval.`,
      type: "APPROVAL_REQUIRED",
      entityType: "REQUISITION",
      entityId: pr.id,
    });
  }

  await recordAudit(tx, {
    tenantId: user.tenantId,
    actorUserId: user.userId,
    actorRole: user.role,
    action: "REQUISITION_RESUBMITTED",
    entityType: "REQUISITION",
    entityId: pr.id,
    beforeState: {
      status: pr.status,
      revisionNumber: pr.revisionNumber,
    },
    afterState: {
      status: updatedPr.status,
      revisionNumber: nextRevision,
      budgetId: reservedBudget.id,
      reservedBudgetAmount: pr.estimatedTotal,
      workflowId,
      approvalStepCount: steps.length,
    },
    ipAddress: meta.ipAddress ?? null,
    requestId: meta.requestId,
  });

  return getRequisitionById(tx, user, pr.id);
}

function canUserAccessInboxStep(
  user: SessionUser,
  step: { requiredRoleKey: string; assignedApproverId: string | null },
  departmentId: string | null
): boolean {
  if (user.role === "COMPANY_ADMIN" || user.role === "SUPER_ADMIN") {
    return true;
  }

  if (step.assignedApproverId && step.assignedApproverId !== user.userId) {
    // Allow PROCUREMENT_MANAGER override on DEPARTMENT_MANAGER steps
    if (!(user.role === "PROCUREMENT_MANAGER" && step.requiredRoleKey === "DEPARTMENT_MANAGER")) {
      return false;
    }
  }

  if (step.requiredRoleKey === "DEPARTMENT_MANAGER") {
    if (user.role === "PROCUREMENT_MANAGER") return true;
    if (user.role === "DEPARTMENT_MANAGER") {
      return Boolean(user.departmentId && departmentId && user.departmentId === departmentId);
    }
    return false;
  }

  return user.role === step.requiredRoleKey;
}

export async function listApprovalInbox(tx: AppDatabase, user: SessionUser) {
  // Fetch all PENDING steps in tenant ordered by stepOrder
  const pendingSteps = await tx
    .select({
      stepId: approvalSteps.id,
      entityType: approvalSteps.entityType,
      entityId: approvalSteps.entityId,
      workflowId: approvalSteps.workflowId,
      workflowName: approvalWorkflows.name,
      stepOrder: approvalSteps.stepOrder,
      requiredRoleKey: approvalSteps.requiredRoleKey,
      assignedApproverId: approvalSteps.assignedApproverId,
      stepStatus: approvalSteps.status,
      createdAt: approvalSteps.createdAt,
    })
    .from(approvalSteps)
    .leftJoin(approvalWorkflows, eq(approvalSteps.workflowId, approvalWorkflows.id))
    .where(and(eq(approvalSteps.tenantId, user.tenantId), eq(approvalSteps.status, "PENDING")))
    .orderBy(asc(approvalSteps.stepOrder), asc(approvalSteps.createdAt));

  // Keep only the current active (lowest stepOrder) PENDING step per (entityType, entityId)
  const activeStepByEntity = new Map<string, (typeof pendingSteps)[number]>();
  for (const s of pendingSteps) {
    const key = `${s.entityType}:${s.entityId}`;
    if (!activeStepByEntity.has(key)) {
      activeStepByEntity.set(key, s);
    }
  }

  const activeSteps = Array.from(activeStepByEntity.values());
  if (activeSteps.length === 0) return [];

  const prIds = activeSteps
    .filter((s) => s.entityType === "REQUISITION")
    .map((s) => s.entityId);
  const poIds = activeSteps
    .filter((s) => s.entityType === "PURCHASE_ORDER")
    .map((s) => s.entityId);

  const prMap = new Map<
    string,
    {
      id: string;
      prNumber: string;
      revisionNumber: number;
      title: string;
      departmentId: string;
      departmentName: string;
      departmentCode: string;
      requesterId: string;
      requesterName: string;
      currency: string;
      estimatedTotal: string;
      status: string;
      requiredDeliveryDate: string;
      submittedAt: Date | null;
    }
  >();

  if (prIds.length > 0) {
    const prRows = await tx
      .select({
        id: requisitions.id,
        prNumber: requisitions.prNumber,
        revisionNumber: requisitions.revisionNumber,
        title: requisitions.title,
        departmentId: requisitions.departmentId,
        departmentName: departments.name,
        departmentCode: departments.code,
        requesterId: requisitions.requesterId,
        requesterName: users.fullName,
        currency: requisitions.currency,
        estimatedTotal: requisitions.estimatedTotal,
        status: requisitions.status,
        requiredDeliveryDate: requisitions.requiredDeliveryDate,
        submittedAt: requisitions.submittedAt,
      })
      .from(requisitions)
      .innerJoin(departments, eq(requisitions.departmentId, departments.id))
      .innerJoin(users, eq(requisitions.requesterId, users.id))
      .where(and(eq(requisitions.tenantId, user.tenantId), inArray(requisitions.id, prIds)));

    for (const r of prRows) {
      prMap.set(r.id, r);
    }
  }

  const poMap = new Map<
    string,
    {
      id: string;
      poNumber: string;
      revisionNumber: number;
      requisitionId: string;
      departmentId: string | null;
      departmentName: string | null;
      createdBy: string;
      creatorName: string;
      currency: string;
      totalAmount: string;
      status: string;
      expectedDeliveryDate: string;
    }
  >();

  if (poIds.length > 0) {
    const poRows = await tx
      .select({
        id: purchaseOrders.id,
        poNumber: purchaseOrders.poNumber,
        revisionNumber: purchaseOrders.revisionNumber,
        requisitionId: purchaseOrders.requisitionId,
        departmentId: requisitions.departmentId,
        departmentName: departments.name,
        createdBy: purchaseOrders.createdBy,
        creatorName: users.fullName,
        currency: purchaseOrders.currency,
        totalAmount: purchaseOrders.totalAmount,
        status: purchaseOrders.status,
        expectedDeliveryDate: purchaseOrders.expectedDeliveryDate,
      })
      .from(purchaseOrders)
      .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
      .innerJoin(departments, eq(requisitions.departmentId, departments.id))
      .innerJoin(users, eq(purchaseOrders.createdBy, users.id))
      .where(and(eq(purchaseOrders.tenantId, user.tenantId), inArray(purchaseOrders.id, poIds)));

    for (const p of poRows) {
      poMap.set(p.id, p);
    }
  }

  const inboxItems = [];
  for (const step of activeSteps) {
    if (step.entityType === "REQUISITION") {
      const pr = prMap.get(step.entityId);
      if (!pr || (pr.status !== "PENDING_APPROVAL" && pr.status !== "SUBMITTED")) continue;
      if (!canUserAccessInboxStep(user, step, pr.departmentId)) continue;

      inboxItems.push({
        stepId: step.stepId,
        entityType: step.entityType,
        entityId: step.entityId,
        workflowId: step.workflowId,
        workflowName: step.workflowName,
        stepOrder: step.stepOrder,
        requiredRoleKey: step.requiredRoleKey,
        assignedApproverId: step.assignedApproverId,
        status: step.stepStatus,
        createdAt: step.createdAt,
        documentNumber: pr.prNumber,
        revisionNumber: pr.revisionNumber,
        title: pr.title,
        departmentId: pr.departmentId,
        departmentCode: pr.departmentCode,
        departmentName: pr.departmentName,
        requesterId: pr.requesterId,
        requesterName: pr.requesterName,
        currency: pr.currency,
        amount: pr.estimatedTotal,
        entityStatus: pr.status,
        dueDate: pr.requiredDeliveryDate,
        submittedAt: pr.submittedAt,
      });
    } else if (step.entityType === "PURCHASE_ORDER") {
      const po = poMap.get(step.entityId);
      if (!po || po.status !== "PENDING_APPROVAL") continue;
      if (!canUserAccessInboxStep(user, step, po.departmentId)) continue;

      inboxItems.push({
        stepId: step.stepId,
        entityType: step.entityType,
        entityId: step.entityId,
        workflowId: step.workflowId,
        workflowName: step.workflowName,
        stepOrder: step.stepOrder,
        requiredRoleKey: step.requiredRoleKey,
        assignedApproverId: step.assignedApproverId,
        status: step.stepStatus,
        createdAt: step.createdAt,
        documentNumber: po.poNumber,
        revisionNumber: po.revisionNumber,
        title: `Purchase Order ${po.poNumber}`,
        departmentId: po.departmentId,
        departmentCode: null,
        departmentName: po.departmentName,
        requesterId: po.createdBy,
        requesterName: po.creatorName,
        currency: po.currency,
        amount: po.totalAmount,
        entityStatus: po.status,
        dueDate: po.expectedDeliveryDate,
        submittedAt: step.createdAt,
      });
    }
  }

  return inboxItems;
}

export async function decideApprovalStep(
  tx: AppDatabase,
  user: SessionUser,
  stepId: string,
  input: z.infer<typeof approvalDecisionSchema>,
  meta: { ipAddress?: string | null; requestId: string }
) {
  const [step] = await tx
    .select()
    .from(approvalSteps)
    .where(and(eq(approvalSteps.id, stepId), eq(approvalSteps.tenantId, user.tenantId)))
    .for("update");

  if (!step) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Approval step not found.", 404);
  }

  if (step.status !== "PENDING") {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      `Approval step has already been decided (${step.status}).`,
      422
    );
  }

  // Ensure prior steps in the sequence have already been resolved
  const earlierPending = await tx
    .select({ id: approvalSteps.id })
    .from(approvalSteps)
    .where(
      and(
        eq(approvalSteps.tenantId, user.tenantId),
        eq(approvalSteps.entityType, step.entityType),
        eq(approvalSteps.entityId, step.entityId),
        eq(approvalSteps.status, "PENDING"),
        lt(approvalSteps.stepOrder, step.stepOrder)
      )
    );

  if (earlierPending.length > 0) {
    throw new AppError(
      ERROR_CODES.INVALID_STATE_TRANSITION,
      "Preceding approval steps must be completed before deciding this step.",
      422
    );
  }

  // Load target entity and verify department scope + authorization
  if (step.entityType === "REQUISITION") {
    const [pr] = await tx
      .select()
      .from(requisitions)
      .where(and(eq(requisitions.id, step.entityId), eq(requisitions.tenantId, user.tenantId)))
      .for("update");

    if (!pr) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Associated purchase requisition not found.", 404);
    }

    if (pr.status !== "PENDING_APPROVAL" && pr.status !== "SUBMITTED") {
      throw new AppError(
        ERROR_CODES.INVALID_STATE_TRANSITION,
        `Requisition is not awaiting approval (current status: '${pr.status}').`,
        422
      );
    }

    assertActorAuthorizedForStep(user, step, pr.departmentId);

    const now = new Date();
    const [updatedStep] = await tx
      .update(approvalSteps)
      .set({
        status: input.decision,
        actedByUserId: user.userId,
        comments: input.comments ?? null,
        actedAt: now,
      })
      .where(and(eq(approvalSteps.id, step.id), eq(approvalSteps.tenantId, user.tenantId)))
      .returning();

    let nextEntityStatus = pr.status;

    if (input.decision === "APPROVED") {
      const remainingSteps = await tx
        .select()
        .from(approvalSteps)
        .where(
          and(
            eq(approvalSteps.tenantId, user.tenantId),
            eq(approvalSteps.entityType, "REQUISITION"),
            eq(approvalSteps.entityId, pr.id),
            eq(approvalSteps.status, "PENDING"),
            ne(approvalSteps.id, step.id)
          )
        )
        .orderBy(asc(approvalSteps.stepOrder));

      if (remainingSteps.length === 0) {
        nextEntityStatus = "APPROVED";
        await tx
          .update(requisitions)
          .set({
            status: "APPROVED",
            approvedAt: now,
            updatedAt: now,
          })
          .where(and(eq(requisitions.id, pr.id), eq(requisitions.tenantId, user.tenantId)));

        await createNotifications(tx, {
          tenantId: user.tenantId,
          userIds: [pr.requesterId],
          title: `Requisition Approved: ${pr.prNumber}`,
          message: `Your purchase requisition "${pr.title}" has been fully approved and is ready for sourcing.`,
          type: "REQUISITION_APPROVED",
          entityType: "REQUISITION",
          entityId: pr.id,
        });
      } else {
        const nextStep = remainingSteps[0];
        const nextApproverIds = await resolveApproverUserIdsForStep(
          tx,
          user.tenantId,
          nextStep,
          pr.departmentId
        );
        await createNotifications(tx, {
          tenantId: user.tenantId,
          userIds: nextApproverIds,
          title: `Approval Required: ${pr.prNumber}`,
          message: `${pr.title} (${pr.currency} ${dec(pr.estimatedTotal).toFixed(2)}) advanced to Step ${nextStep.stepOrder} (${nextStep.requiredRoleKey}).`,
          type: "APPROVAL_REQUIRED",
          entityType: "REQUISITION",
          entityId: pr.id,
        });
      }
    } else if (input.decision === "REJECTED") {
      nextEntityStatus = "REJECTED";
      await tx
        .update(approvalSteps)
        .set({ status: "SKIPPED" })
        .where(
          and(
            eq(approvalSteps.tenantId, user.tenantId),
            eq(approvalSteps.entityType, "REQUISITION"),
            eq(approvalSteps.entityId, pr.id),
            eq(approvalSteps.status, "PENDING"),
            ne(approvalSteps.id, step.id)
          )
        );

      await releaseReservedBudget(tx, user.tenantId, pr.budgetId, pr.estimatedTotal);

      await tx
        .update(requisitions)
        .set({
          status: "REJECTED",
          updatedAt: now,
        })
        .where(and(eq(requisitions.id, pr.id), eq(requisitions.tenantId, user.tenantId)));

      await createNotifications(tx, {
        tenantId: user.tenantId,
        userIds: [pr.requesterId],
        title: `Requisition Rejected: ${pr.prNumber}`,
        message: `Your requisition "${pr.title}" was rejected by ${user.fullName}.${input.comments ? ` Reason: ${input.comments}` : ""}`,
        type: "REQUISITION_REJECTED",
        entityType: "REQUISITION",
        entityId: pr.id,
      });
    } else {
      // REVISION_REQUESTED
      nextEntityStatus = "REVISION_REQUESTED";
      await tx
        .update(approvalSteps)
        .set({ status: "SKIPPED" })
        .where(
          and(
            eq(approvalSteps.tenantId, user.tenantId),
            eq(approvalSteps.entityType, "REQUISITION"),
            eq(approvalSteps.entityId, pr.id),
            eq(approvalSteps.status, "PENDING"),
            ne(approvalSteps.id, step.id)
          )
        );

      // Release reserved budget so edits & resubmit can cleanly re-validate and re-reserve
      await releaseReservedBudget(tx, user.tenantId, pr.budgetId, pr.estimatedTotal);

      await tx
        .update(requisitions)
        .set({
          status: "REVISION_REQUESTED",
          updatedAt: now,
        })
        .where(and(eq(requisitions.id, pr.id), eq(requisitions.tenantId, user.tenantId)));

      await createNotifications(tx, {
        tenantId: user.tenantId,
        userIds: [pr.requesterId],
        title: `Revision Requested: ${pr.prNumber}`,
        message: `Revision requested on "${pr.title}" by ${user.fullName}.${input.comments ? ` Comments: ${input.comments}` : ""}`,
        type: "REQUISITION_REVISION_REQUESTED",
        entityType: "REQUISITION",
        entityId: pr.id,
      });
    }

    await recordAudit(tx, {
      tenantId: user.tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: `APPROVAL_STEP_${input.decision}`,
      entityType: "REQUISITION",
      entityId: pr.id,
      beforeState: {
        stepId: step.id,
        stepOrder: step.stepOrder,
        stepStatus: step.status,
        requisitionStatus: pr.status,
      },
      afterState: {
        stepId: updatedStep.id,
        stepOrder: updatedStep.stepOrder,
        stepStatus: updatedStep.status,
        requisitionStatus: nextEntityStatus,
        comments: updatedStep.comments,
      },
      ipAddress: meta.ipAddress ?? null,
      requestId: meta.requestId,
    });

    return {
      step: updatedStep,
      entityType: "REQUISITION",
      entityId: pr.id,
      entityStatus: nextEntityStatus,
    };
  }

  if (step.entityType === "PURCHASE_ORDER") {
    const [poRow] = await tx
      .select({
        po: purchaseOrders,
        departmentId: requisitions.departmentId,
      })
      .from(purchaseOrders)
      .innerJoin(requisitions, eq(purchaseOrders.requisitionId, requisitions.id))
      .where(
        and(eq(purchaseOrders.id, step.entityId), eq(purchaseOrders.tenantId, user.tenantId))
      );

    if (!poRow) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Associated purchase order not found.", 404);
    }

    const { po, departmentId } = poRow;
    if (po.status !== "PENDING_APPROVAL") {
      throw new AppError(
        ERROR_CODES.INVALID_STATE_TRANSITION,
        `Purchase order is not awaiting approval (current status: '${po.status}').`,
        422
      );
    }

    assertActorAuthorizedForStep(user, step, departmentId);

    const now = new Date();
    const [updatedStep] = await tx
      .update(approvalSteps)
      .set({
        status: input.decision,
        actedByUserId: user.userId,
        comments: input.comments ?? null,
        actedAt: now,
      })
      .where(and(eq(approvalSteps.id, step.id), eq(approvalSteps.tenantId, user.tenantId)))
      .returning();

    let nextPoStatus = po.status;
    if (input.decision === "APPROVED") {
      const remainingSteps = await tx
        .select()
        .from(approvalSteps)
        .where(
          and(
            eq(approvalSteps.tenantId, user.tenantId),
            eq(approvalSteps.entityType, "PURCHASE_ORDER"),
            eq(approvalSteps.entityId, po.id),
            eq(approvalSteps.status, "PENDING"),
            ne(approvalSteps.id, step.id)
          )
        )
        .orderBy(asc(approvalSteps.stepOrder));

      if (remainingSteps.length === 0) {
        nextPoStatus = "APPROVED";
        await tx
          .update(purchaseOrders)
          .set({
            status: "APPROVED",
            approvedBy: user.userId,
            approvedAt: now,
            updatedAt: now,
          })
          .where(and(eq(purchaseOrders.id, po.id), eq(purchaseOrders.tenantId, user.tenantId)));

        await createNotifications(tx, {
          tenantId: user.tenantId,
          userIds: [po.createdBy],
          title: `Purchase Order Approved: ${po.poNumber}`,
          message: `Purchase Order ${po.poNumber} has been approved and is ready to issue.`,
          type: "PO_APPROVED",
          entityType: "PURCHASE_ORDER",
          entityId: po.id,
        });
      } else {
        const nextStep = remainingSteps[0];
        const nextApproverIds = await resolveApproverUserIdsForStep(
          tx,
          user.tenantId,
          nextStep,
          departmentId
        );
        await createNotifications(tx, {
          tenantId: user.tenantId,
          userIds: nextApproverIds,
          title: `PO Approval Required: ${po.poNumber}`,
          message: `Purchase Order ${po.poNumber} advanced to Step ${nextStep.stepOrder}.`,
          type: "APPROVAL_REQUIRED",
          entityType: "PURCHASE_ORDER",
          entityId: po.id,
        });
      }
    } else {
      nextPoStatus = input.decision === "REJECTED" ? "CANCELLED" : "DRAFT";
      await tx
        .update(approvalSteps)
        .set({ status: "SKIPPED" })
        .where(
          and(
            eq(approvalSteps.tenantId, user.tenantId),
            eq(approvalSteps.entityType, "PURCHASE_ORDER"),
            eq(approvalSteps.entityId, po.id),
            eq(approvalSteps.status, "PENDING"),
            ne(approvalSteps.id, step.id)
          )
        );

      await tx
        .update(purchaseOrders)
        .set({
          status: nextPoStatus,
          updatedAt: now,
        })
        .where(and(eq(purchaseOrders.id, po.id), eq(purchaseOrders.tenantId, user.tenantId)));

      await createNotifications(tx, {
        tenantId: user.tenantId,
        userIds: [po.createdBy],
        title: `PO ${input.decision === "REJECTED" ? "Rejected" : "Revision Requested"}: ${po.poNumber}`,
        message: `Purchase Order ${po.poNumber} decision: ${input.decision}.${input.comments ? ` Comments: ${input.comments}` : ""}`,
        type: `PO_${input.decision}`,
        entityType: "PURCHASE_ORDER",
        entityId: po.id,
      });
    }

    await recordAudit(tx, {
      tenantId: user.tenantId,
      actorUserId: user.userId,
      actorRole: user.role,
      action: `APPROVAL_STEP_${input.decision}`,
      entityType: "PURCHASE_ORDER",
      entityId: po.id,
      beforeState: { stepId: step.id, poStatus: po.status },
      afterState: { stepId: updatedStep.id, poStatus: nextPoStatus, comments: updatedStep.comments },
      ipAddress: meta.ipAddress ?? null,
      requestId: meta.requestId,
    });

    return {
      step: updatedStep,
      entityType: "PURCHASE_ORDER",
      entityId: po.id,
      entityStatus: nextPoStatus,
    };
  }

  throw new AppError(
    ERROR_CODES.VALIDATION_ERROR,
    `Unsupported approval entity type '${step.entityType}'.`,
    400
  );
}

function assertActorAuthorizedForStep(
  user: SessionUser,
  step: typeof approvalSteps.$inferSelect,
  resourceDepartmentId: string | null
): void {
  if (user.role === "COMPANY_ADMIN") {
    return;
  }

  if (step.requiredRoleKey === "DEPARTMENT_MANAGER") {
    if (user.role === "PROCUREMENT_MANAGER") {
      return;
    }
    if (user.role === "DEPARTMENT_MANAGER") {
      if (!user.departmentId || !resourceDepartmentId || user.departmentId !== resourceDepartmentId) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
          "DEPARTMENT_MANAGER can only approve requisitions belonging to their own department.",
          403
        );
      }
      if (step.assignedApproverId && step.assignedApproverId !== user.userId) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
          "This approval step is assigned to a specific approver.",
          403
        );
      }
      return;
    }
    throw new AppError(
      ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
      "Only the department manager, procurement manager, or company admin can decide this step.",
      403
    );
  }

  if (user.role !== step.requiredRoleKey) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
      `This approval step requires the ${step.requiredRoleKey} role.`,
      403
    );
  }

  if (step.assignedApproverId && step.assignedApproverId !== user.userId) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
      "This approval step is assigned to a specific approver.",
      403
    );
  }
}

export async function listApprovalWorkflows(tx: AppDatabase, tenantId: string) {
  return tx
    .select({
      id: approvalWorkflows.id,
      tenantId: approvalWorkflows.tenantId,
      name: approvalWorkflows.name,
      departmentId: approvalWorkflows.departmentId,
      departmentCode: departments.code,
      departmentName: departments.name,
      categoryId: approvalWorkflows.categoryId,
      categoryName: productCategories.name,
      minAmount: approvalWorkflows.minAmount,
      maxAmount: approvalWorkflows.maxAmount,
      stepsConfig: approvalWorkflows.stepsConfig,
      priority: approvalWorkflows.priority,
      isActive: approvalWorkflows.isActive,
      createdAt: approvalWorkflows.createdAt,
    })
    .from(approvalWorkflows)
    .leftJoin(departments, eq(approvalWorkflows.departmentId, departments.id))
    .leftJoin(productCategories, eq(approvalWorkflows.categoryId, productCategories.id))
    .where(eq(approvalWorkflows.tenantId, tenantId))
    .orderBy(asc(approvalWorkflows.priority), asc(approvalWorkflows.createdAt));
}

function validateWorkflowInputSemantics(
  minAmountStr: string,
  maxAmountStr: string | null,
  stepsConfig: Array<{ stepOrder: number; roleKey: RoleKey; approverUserId?: string | null; mandatory: boolean }>
) {
  if (cmpDecimal(minAmountStr, 0) < 0) {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "minAmount cannot be negative.", 400);
  }
  if (maxAmountStr !== null && cmpDecimal(maxAmountStr, minAmountStr) < 0) {
    throw new AppError(
      ERROR_CODES.VALIDATION_ERROR,
      "maxAmount must be greater than or equal to minAmount.",
      400
    );
  }

  for (const s of stepsConfig) {
    if (!hasPermission(s.roleKey, "approvals:decide")) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        `Role '${s.roleKey}' does not hold approvals:decide permission and cannot be an approver role.`,
        400
      );
    }
  }
}

export async function createApprovalWorkflow(
  tx: AppDatabase,
  user: SessionUser,
  input: z.infer<typeof createApprovalWorkflowSchema>,
  meta: { ipAddress?: string | null; requestId: string }
) {
  const minAmount = money(input.minAmount);
  const maxAmount =
    input.maxAmount !== undefined &&
    input.maxAmount !== null &&
    String(input.maxAmount).trim() !== ""
      ? money(input.maxAmount)
      : null;

  validateWorkflowInputSemantics(minAmount, maxAmount, input.stepsConfig);

  if (input.departmentId) {
    const [dept] = await tx
      .select({ id: departments.id })
      .from(departments)
      .where(and(eq(departments.id, input.departmentId), eq(departments.tenantId, user.tenantId)));
    if (!dept) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Department not found in this organization.", 404);
    }
  }

  if (input.categoryId) {
    const [cat] = await tx
      .select({ id: productCategories.id })
      .from(productCategories)
      .where(
        and(eq(productCategories.id, input.categoryId), eq(productCategories.tenantId, user.tenantId))
      );
    if (!cat) {
      throw new AppError(
        ERROR_CODES.NOT_FOUND,
        "Product category not found in this organization.",
        404
      );
    }
  }

  const approverIds = Array.from(
    new Set(
      input.stepsConfig
        .map((s) => s.approverUserId)
        .filter((v): v is string => Boolean(v))
    )
  );
  if (approverIds.length > 0) {
    const activeMembers = await tx
      .select({ userId: memberships.userId })
      .from(memberships)
      .where(
        and(
          eq(memberships.tenantId, user.tenantId),
          eq(memberships.status, "ACTIVE"),
          inArray(memberships.userId, approverIds)
        )
      );
    const activeSet = new Set(activeMembers.map((m) => m.userId));
    for (const id of approverIds) {
      if (!activeSet.has(id)) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND,
          `Approver user ${id} does not have an active membership in this organization.`,
          404
        );
      }
    }
  }

  const normalizedSteps = [...input.stepsConfig]
    .sort((a, b) => a.stepOrder - b.stepOrder)
    .map((s, idx) => ({
      stepOrder: idx + 1,
      roleKey: s.roleKey,
      approverUserId: s.approverUserId ?? null,
      mandatory: s.mandatory,
    }));

  const [created] = await tx
    .insert(approvalWorkflows)
    .values({
      tenantId: user.tenantId,
      name: input.name,
      departmentId: input.departmentId ?? null,
      categoryId: input.categoryId ?? null,
      minAmount,
      maxAmount,
      stepsConfig: normalizedSteps,
      priority: input.priority,
      isActive: input.isActive,
    })
    .returning();

  await recordAudit(tx, {
    tenantId: user.tenantId,
    actorUserId: user.userId,
    actorRole: user.role,
    action: "APPROVAL_WORKFLOW_CREATED",
    entityType: "APPROVAL_WORKFLOW",
    entityId: created.id,
    afterState: {
      name: created.name,
      minAmount: created.minAmount,
      maxAmount: created.maxAmount,
      priority: created.priority,
      stepCount: created.stepsConfig.length,
    },
    ipAddress: meta.ipAddress ?? null,
    requestId: meta.requestId,
  });

  return created;
}

export async function updateApprovalWorkflow(
  tx: AppDatabase,
  user: SessionUser,
  input: z.infer<typeof updateApprovalWorkflowSchema>,
  meta: { ipAddress?: string | null; requestId: string }
) {
  const [existing] = await tx
    .select()
    .from(approvalWorkflows)
    .where(and(eq(approvalWorkflows.id, input.id), eq(approvalWorkflows.tenantId, user.tenantId)));

  if (!existing) {
    throw new AppError(ERROR_CODES.NOT_FOUND, "Approval workflow not found.", 404);
  }

  const nextMin = input.minAmount !== undefined ? money(input.minAmount) : existing.minAmount;
  const nextMax =
    input.maxAmount !== undefined
      ? input.maxAmount !== null && String(input.maxAmount).trim() !== ""
        ? money(input.maxAmount)
        : null
      : existing.maxAmount;
  const nextSteps = input.stepsConfig
    ? [...input.stepsConfig]
        .sort((a, b) => a.stepOrder - b.stepOrder)
        .map((s, idx) => ({
          stepOrder: idx + 1,
          roleKey: s.roleKey,
          approverUserId: s.approverUserId ?? null,
          mandatory: s.mandatory,
        }))
    : (existing.stepsConfig as Array<{
        stepOrder: number;
        roleKey: RoleKey;
        approverUserId?: string | null;
        mandatory: boolean;
      }>);

  validateWorkflowInputSemantics(nextMin, nextMax, nextSteps);

  if (input.departmentId) {
    const [dept] = await tx
      .select({ id: departments.id })
      .from(departments)
      .where(and(eq(departments.id, input.departmentId), eq(departments.tenantId, user.tenantId)));
    if (!dept) {
      throw new AppError(ERROR_CODES.NOT_FOUND, "Department not found in this organization.", 404);
    }
  }

  if (input.categoryId) {
    const [cat] = await tx
      .select({ id: productCategories.id })
      .from(productCategories)
      .where(
        and(eq(productCategories.id, input.categoryId), eq(productCategories.tenantId, user.tenantId))
      );
    if (!cat) {
      throw new AppError(
        ERROR_CODES.NOT_FOUND,
        "Product category not found in this organization.",
        404
      );
    }
  }

  if (input.stepsConfig) {
    const approverIds = Array.from(
      new Set(
        nextSteps
          .map((s) => s.approverUserId)
          .filter((v): v is string => Boolean(v))
      )
    );
    if (approverIds.length > 0) {
      const activeMembers = await tx
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(
          and(
            eq(memberships.tenantId, user.tenantId),
            eq(memberships.status, "ACTIVE"),
            inArray(memberships.userId, approverIds)
          )
        );
      const activeSet = new Set(activeMembers.map((m) => m.userId));
      for (const id of approverIds) {
        if (!activeSet.has(id)) {
          throw new AppError(
            ERROR_CODES.NOT_FOUND,
            `Approver user ${id} does not have an active membership in this organization.`,
            404
          );
        }
      }
    }
  }

  const [updated] = await tx
    .update(approvalWorkflows)
    .set({
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.departmentId !== undefined ? { departmentId: input.departmentId } : {}),
      ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
      minAmount: nextMin,
      maxAmount: nextMax,
      stepsConfig: nextSteps,
      ...(input.priority !== undefined ? { priority: input.priority } : {}),
      ...(input.isActive !== undefined ? { isActive: input.isActive } : {}),
    })
    .where(and(eq(approvalWorkflows.id, existing.id), eq(approvalWorkflows.tenantId, user.tenantId)))
    .returning();

  await recordAudit(tx, {
    tenantId: user.tenantId,
    actorUserId: user.userId,
    actorRole: user.role,
    action: "APPROVAL_WORKFLOW_UPDATED",
    entityType: "APPROVAL_WORKFLOW",
    entityId: existing.id,
    beforeState: {
      name: existing.name,
      isActive: existing.isActive,
      priority: existing.priority,
    },
    afterState: {
      name: updated.name,
      isActive: updated.isActive,
      priority: updated.priority,
    },
    ipAddress: meta.ipAddress ?? null,
    requestId: meta.requestId,
  });

  return updated;
}
