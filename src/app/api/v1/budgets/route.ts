import { and, desc, eq, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { paginationQuerySchema, uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { addMoney, money, subMoney } from "@/lib/decimal";
import {
  assertDepartmentScope,
  parseJsonBody,
  withAuthorizedTenant,
} from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { budgets, departments, productCategories } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const createBudgetSchema = z.object({
  departmentId: z.string().uuid(),
  fiscalYear: z.string().trim().min(3).max(20),
  categoryId: z.string().uuid().optional().nullable(),
  allocatedAmount: z.coerce.number().positive(),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(
      req,
      ["settings:read", "requisitions:read", "analytics:read"],
      async ({ user, tx }) => {
        const url = new URL(req.url);
        const { page, pageSize } = paginationQuerySchema.parse({
          page: url.searchParams.get("page") ?? undefined,
          pageSize: url.searchParams.get("pageSize") ?? undefined,
        });

        const departmentIdParam = url.searchParams.get("departmentId")?.trim() || null;
        const fiscalYearParam = url.searchParams.get("fiscalYear")?.trim() || null;

        if (departmentIdParam) {
          const parsedDept = uuidSchema.safeParse(departmentIdParam);
          if (!parsedDept.success) {
            throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid departmentId.", 400);
          }
          assertDepartmentScope(user, parsedDept.data);
        }

        const conditions: SQL[] = [eq(budgets.tenantId, user.tenantId)];
        if (user.role === "DEPARTMENT_MANAGER" && user.departmentId) {
          conditions.push(eq(budgets.departmentId, user.departmentId));
        } else if (departmentIdParam) {
          conditions.push(eq(budgets.departmentId, departmentIdParam));
        }

        if (fiscalYearParam) {
          conditions.push(eq(budgets.fiscalYear, fiscalYearParam));
        }

        const whereClause = and(...conditions);

        const [{ count: total }] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(budgets)
          .where(whereClause);

        const rows = await tx
          .select({
            id: budgets.id,
            tenantId: budgets.tenantId,
            departmentId: budgets.departmentId,
            departmentCode: departments.code,
            departmentName: departments.name,
            fiscalYear: budgets.fiscalYear,
            categoryId: budgets.categoryId,
            categoryName: productCategories.name,
            allocatedAmount: budgets.allocatedAmount,
            reservedAmount: budgets.reservedAmount,
            spentAmount: budgets.spentAmount,
            createdAt: budgets.createdAt,
            updatedAt: budgets.updatedAt,
          })
          .from(budgets)
          .innerJoin(departments, eq(budgets.departmentId, departments.id))
          .leftJoin(productCategories, eq(budgets.categoryId, productCategories.id))
          .where(whereClause)
          .orderBy(desc(budgets.createdAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize);

        const enriched = rows.map((row) => ({
          ...row,
          availableAmount: subMoney(
            row.allocatedAmount,
            addMoney(row.reservedAmount, row.spentAmount)
          ),
        }));

        return ok(enriched, {
          requestId,
          pagination: { page, pageSize, total },
        });
      }
    );
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const body = await parseJsonBody(req, createBudgetSchema);

    return await withAuthorizedTenant(req, "settings:write", async ({ user, tx }) => {
      const [dept] = await tx
        .select({ id: departments.id })
        .from(departments)
        .where(
          and(
            eq(departments.id, body.departmentId),
            eq(departments.tenantId, user.tenantId)
          )
        );
      if (!dept) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND,
          "Department not found in this organization.",
          404
        );
      }

      if (body.categoryId) {
        const [cat] = await tx
          .select({ id: productCategories.id })
          .from(productCategories)
          .where(
            and(
              eq(productCategories.id, body.categoryId),
              eq(productCategories.tenantId, user.tenantId)
            )
          );
        if (!cat) {
          throw new AppError(
            ERROR_CODES.NOT_FOUND,
            "Product category not found in this organization.",
            404
          );
        }
      }

      const [existingBudget] = await tx
        .select({ id: budgets.id })
        .from(budgets)
        .where(
          and(
            eq(budgets.tenantId, user.tenantId),
            eq(budgets.departmentId, body.departmentId),
            eq(budgets.fiscalYear, body.fiscalYear),
            body.categoryId
              ? eq(budgets.categoryId, body.categoryId)
              : isNull(budgets.categoryId)
          )
        );
      if (existingBudget) {
        throw new AppError(
          ERROR_CODES.DUPLICATE_DOCUMENT,
          "A budget already exists for this department, fiscal year, and category.",
          409
        );
      }

      const [created] = await tx
        .insert(budgets)
        .values({
          tenantId: user.tenantId,
          departmentId: body.departmentId,
          fiscalYear: body.fiscalYear,
          categoryId: body.categoryId ?? null,
          allocatedAmount: money(body.allocatedAmount),
          reservedAmount: money(0),
          spentAmount: money(0),
        })
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "BUDGET_CREATED",
        entityType: "budget",
        entityId: created.id,
        afterState: {
          departmentId: created.departmentId,
          fiscalYear: created.fiscalYear,
          allocatedAmount: created.allocatedAmount,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(
        {
          ...created,
          availableAmount: created.allocatedAmount,
        },
        { status: 201, requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
