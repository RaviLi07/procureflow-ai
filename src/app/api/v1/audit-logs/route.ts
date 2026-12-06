import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { paginationQuerySchema, uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { auditLogs, users } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "audit:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      const entityType = url.searchParams.get("entityType")?.trim() || null;
      const action = url.searchParams.get("action")?.trim() || null;
      const actorUserId = url.searchParams.get("actorUserId")?.trim() || null;
      const entityId = url.searchParams.get("entityId")?.trim() || null;

      if (actorUserId && !uuidSchema.safeParse(actorUserId).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid actorUserId.", 400);
      }
      if (entityId && !uuidSchema.safeParse(entityId).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid entityId.", 400);
      }

      const conditions: SQL[] = [eq(auditLogs.tenantId, user.tenantId)];
      if (entityType) conditions.push(eq(auditLogs.entityType, entityType));
      if (action) conditions.push(eq(auditLogs.action, action));
      if (actorUserId) conditions.push(eq(auditLogs.actorUserId, actorUserId));
      if (entityId) conditions.push(eq(auditLogs.entityId, entityId));
      if (search) {
        const cond = or(
          ilike(auditLogs.action, `%${search}%`),
          ilike(auditLogs.entityType, `%${search}%`),
          ilike(auditLogs.requestId, `%${search}%`)
        );
        if (cond) conditions.push(cond);
      }

      const whereClause = and(...conditions);

      const [{ count: total }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(auditLogs)
        .where(whereClause);

      const rows = await tx
        .select({
          id: auditLogs.id,
          tenantId: auditLogs.tenantId,
          actorUserId: auditLogs.actorUserId,
          actorEmail: users.email,
          actorFullName: users.fullName,
          actorRole: auditLogs.actorRole,
          action: auditLogs.action,
          entityType: auditLogs.entityType,
          entityId: auditLogs.entityId,
          beforeState: auditLogs.beforeState,
          afterState: auditLogs.afterState,
          ipAddress: auditLogs.ipAddress,
          requestId: auditLogs.requestId,
          createdAt: auditLogs.createdAt,
        })
        .from(auditLogs)
        .leftJoin(users, eq(auditLogs.actorUserId, users.id))
        .where(whereClause)
        .orderBy(desc(auditLogs.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      return ok(rows, {
        requestId,
        pagination: { page, pageSize, total },
      });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
