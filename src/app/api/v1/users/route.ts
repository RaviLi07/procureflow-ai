import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { paginationQuerySchema } from "@/lib/contracts/api";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { departments, memberships, roles, suppliers, users } from "@/server/db/schema";
import { fail, getRequestId, ok } from "@/server/http/response";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "users:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      const roleFilter = url.searchParams.get("role")?.trim() || null;
      const statusFilter = url.searchParams.get("status")?.trim() || null;

      const conditions: SQL[] = [eq(memberships.tenantId, user.tenantId)];
      if (roleFilter) {
        conditions.push(eq(roles.key, roleFilter));
      }
      if (statusFilter) {
        conditions.push(eq(memberships.status, statusFilter));
      }
      if (search) {
        const searchCond = or(
          ilike(users.fullName, `%${search}%`),
          ilike(users.email, `%${search}%`)
        );
        if (searchCond) conditions.push(searchCond);
      }

      const whereClause = and(...conditions);

      const [{ count: total }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(memberships)
        .innerJoin(users, eq(memberships.userId, users.id))
        .innerJoin(roles, eq(memberships.roleId, roles.id))
        .where(whereClause);

      const rows = await tx
        .select({
          membershipId: memberships.id,
          userId: users.id,
          email: users.email,
          fullName: users.fullName,
          phone: users.phone,
          isActive: users.isActive,
          lastLoginAt: users.lastLoginAt,
          membershipStatus: memberships.status,
          roleKey: roles.key,
          roleName: roles.name,
          departmentId: memberships.departmentId,
          departmentName: departments.name,
          supplierId: memberships.supplierId,
          supplierName: suppliers.legalName,
          createdAt: memberships.createdAt,
        })
        .from(memberships)
        .innerJoin(users, eq(memberships.userId, users.id))
        .innerJoin(roles, eq(memberships.roleId, roles.id))
        .leftJoin(departments, eq(memberships.departmentId, departments.id))
        .leftJoin(suppliers, eq(memberships.supplierId, suppliers.id))
        .where(whereClause)
        .orderBy(desc(memberships.createdAt))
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
