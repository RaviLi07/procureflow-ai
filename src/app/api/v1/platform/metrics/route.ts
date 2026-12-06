import { desc, eq, sql } from "drizzle-orm";
import { assertSuperAdmin, requireAuth, requirePermission } from "@/server/auth/guard";
import { withSystemDb } from "@/server/db/client";
import {
  invoices,
  memberships,
  purchaseOrders,
  requisitions,
  tenants,
  users,
} from "@/server/db/schema";
import { fail, getRequestId, ok } from "@/server/http/response";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const user = await requireAuth(req);
    requirePermission(user, "platform:manage");
    assertSuperAdmin(user);

    const metrics = await withSystemDb(async (tx) => {
      const [{ count: totalTenants }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(tenants);
      const [{ count: activeTenants }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(tenants)
        .where(eq(tenants.status, "ACTIVE"));
      const [{ count: suspendedTenants }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(tenants)
        .where(eq(tenants.status, "SUSPENDED"));

      const [{ count: totalUsers }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users);
      const [{ count: activeUsers }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users)
        .where(eq(users.isActive, true));

      const [{ count: totalMemberships }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(memberships);
      const [{ count: totalRequisitions }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(requisitions);
      const [{ count: totalPurchaseOrders }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(purchaseOrders);
      const [{ count: totalInvoices }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(invoices);

      const recentTenants = await tx
        .select({
          id: tenants.id,
          name: tenants.name,
          slug: tenants.slug,
          status: tenants.status,
          currency: tenants.currency,
          createdAt: tenants.createdAt,
        })
        .from(tenants)
        .orderBy(desc(tenants.createdAt))
        .limit(10);

      return {
        tenants: {
          total: totalTenants,
          active: activeTenants,
          suspended: suspendedTenants,
        },
        users: {
          total: totalUsers,
          active: activeUsers,
        },
        memberships: {
          total: totalMemberships,
        },
        procurement: {
          requisitions: totalRequisitions,
          purchaseOrders: totalPurchaseOrders,
          invoices: totalInvoices,
        },
        recentTenants,
      };
    });

    return ok(metrics, { requestId });
  } catch (err) {
    return fail(err, requestId);
  }
}
