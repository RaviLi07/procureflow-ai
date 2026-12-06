import { and, asc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { paginationQuerySchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { departments, memberships } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const createDepartmentSchema = z.object({
  code: z.string().trim().min(1).max(30),
  name: z.string().trim().min(2).max(120),
  managerUserId: z.string().uuid().optional().nullable(),
  isActive: z.boolean().default(true),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(
      req,
      ["settings:read", "requisitions:read", "users:read"],
      async ({ user, tx }) => {
        const url = new URL(req.url);
        const { page, pageSize, search } = paginationQuerySchema.parse({
          page: url.searchParams.get("page") ?? undefined,
          pageSize: url.searchParams.get("pageSize") ?? undefined,
          search: url.searchParams.get("search") ?? undefined,
        });

        const conditions: SQL[] = [eq(departments.tenantId, user.tenantId)];
        if (search) {
          const cond = or(
            ilike(departments.code, `%${search}%`),
            ilike(departments.name, `%${search}%`)
          );
          if (cond) conditions.push(cond);
        }

        const whereClause = and(...conditions);

        const [{ count: total }] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(departments)
          .where(whereClause);

        const rows = await tx
          .select()
          .from(departments)
          .where(whereClause)
          .orderBy(asc(departments.name))
          .limit(pageSize)
          .offset((page - 1) * pageSize);

        return ok(rows, {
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
    const body = await parseJsonBody(req, createDepartmentSchema);
    const code = body.code.toUpperCase();

    return await withAuthorizedTenant(req, "settings:write", async ({ user, tx }) => {
      const [existing] = await tx
        .select({ id: departments.id })
        .from(departments)
        .where(and(eq(departments.tenantId, user.tenantId), eq(departments.code, code)));

      if (existing) {
        throw new AppError(
          ERROR_CODES.DUPLICATE_DOCUMENT,
          `Department code '${code}' already exists in this organization.`,
          409
        );
      }

      if (body.managerUserId) {
        const [managerMembership] = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.tenantId, user.tenantId),
              eq(memberships.userId, body.managerUserId),
              eq(memberships.status, "ACTIVE")
            )
          );
        if (!managerMembership) {
          throw new AppError(
            ERROR_CODES.NOT_FOUND,
            "Specified department manager does not have an active membership in this organization.",
            404
          );
        }
      }

      const [created] = await tx
        .insert(departments)
        .values({
          tenantId: user.tenantId,
          code,
          name: body.name,
          managerUserId: body.managerUserId ?? null,
          isActive: body.isActive,
        })
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "DEPARTMENT_CREATED",
        entityType: "department",
        entityId: created.id,
        afterState: { code: created.code, name: created.name },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(created, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
