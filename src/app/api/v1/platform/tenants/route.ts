import { desc, ilike, or, sql } from "drizzle-orm";
import { z } from "zod";
import { paginationQuerySchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import {
  assertSuperAdmin,
  ensureSystemRolesAndPermissions,
  parseJsonBody,
  requireAuth,
  requirePermission,
} from "@/server/auth/guard";
import { hashPassword } from "@/server/auth/password";
import { getClientIp } from "@/server/auth/rate-limit";
import { withSystemDb } from "@/server/db/client";
import { departments, memberships, tenants, users, warehouses } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const createTenantSchema = z.object({
  name: z.string().trim().min(2).max(150),
  slug: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9-]+$/, "Slug must contain lowercase letters, numbers, and hyphens only."),
  gstin: z.string().trim().max(20).optional().nullable(),
  pan: z.string().trim().max(20).optional().nullable(),
  currency: z.string().trim().length(3).default("INR"),
  fiscalYearStartMonth: z.coerce.number().int().min(1).max(12).default(4),
  status: z.enum(["ACTIVE", "SUSPENDED", "TRIAL"]).default("ACTIVE"),
  settings: z.record(z.unknown()).optional(),
  adminUser: z
    .object({
      email: z.string().trim().email(),
      fullName: z.string().trim().min(2).max(120),
      password: z.string().min(8).max(128),
    })
    .optional(),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const user = await requireAuth(req);
    requirePermission(user, "platform:manage");
    assertSuperAdmin(user);

    const url = new URL(req.url);
    const { page, pageSize, search } = paginationQuerySchema.parse({
      page: url.searchParams.get("page") ?? undefined,
      pageSize: url.searchParams.get("pageSize") ?? undefined,
      search: url.searchParams.get("search") ?? undefined,
    });

    const whereClause = search
      ? or(ilike(tenants.name, `%${search}%`), ilike(tenants.slug, `%${search}%`))
      : undefined;

    const result = await withSystemDb(async (tx) => {
      const [{ count: total }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(tenants)
        .where(whereClause);

      const rows = await tx
        .select()
        .from(tenants)
        .where(whereClause)
        .orderBy(desc(tenants.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      return { total, rows };
    });

    return ok(result.rows, {
      requestId,
      pagination: { page, pageSize, total: result.total },
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const user = await requireAuth(req);
    requirePermission(user, "platform:manage");
    assertSuperAdmin(user);

    const body = await parseJsonBody(req, createTenantSchema);
    const slug = body.slug.toLowerCase();
    const adminPasswordHash = body.adminUser
      ? await hashPassword(body.adminUser.password)
      : null;

    const created = await withSystemDb(async (tx) => {
      const [existing] = await tx
        .select({ id: tenants.id })
        .from(tenants)
        .where(sql`lower(${tenants.slug}) = ${slug}`);
      if (existing) {
        throw new AppError(
          ERROR_CODES.DUPLICATE_DOCUMENT,
          `Tenant slug '${slug}' already exists.`,
          409
        );
      }

      const [tenant] = await tx
        .insert(tenants)
        .values({
          name: body.name,
          slug,
          gstin: body.gstin ?? null,
          pan: body.pan ?? null,
          currency: (body.currency ?? "INR").toUpperCase(),
          fiscalYearStartMonth: body.fiscalYearStartMonth ?? 4,
          status: body.status ?? "ACTIVE",
          settings: body.settings ?? { approvalAutoEscalateHours: 48, threeWayMatchTolerancePct: 0 },
        })
        .returning();

      if (body.adminUser && adminPasswordHash) {
        const adminEmail = body.adminUser.email.toLowerCase();
        const [existingAdmin] = await tx
          .select({ id: users.id })
          .from(users)
          .where(sql`lower(${users.email}) = ${adminEmail}`);
        if (existingAdmin) {
          throw new AppError(
            ERROR_CODES.DUPLICATE_DOCUMENT,
            `Admin email '${adminEmail}' is already registered.`,
            409
          );
        }

        const roleMap = await ensureSystemRolesAndPermissions(tx);
        const [adminUser] = await tx
          .insert(users)
          .values({
            email: adminEmail,
            passwordHash: adminPasswordHash,
            fullName: body.adminUser.fullName,
            isSuperAdmin: false,
            isActive: true,
          })
          .returning();

        const [dept] = await tx
          .insert(departments)
          .values({
            tenantId: tenant.id,
            code: "OPS",
            name: "General Operations",
            managerUserId: adminUser.id,
          })
          .returning();

        await tx.insert(warehouses).values({
          tenantId: tenant.id,
          code: "WH-MAIN-01",
          name: "Main Warehouse",
          managerUserId: adminUser.id,
        });

        await tx.insert(memberships).values({
          tenantId: tenant.id,
          userId: adminUser.id,
          roleId: roleMap.get("COMPANY_ADMIN")!,
          departmentId: dept.id,
          status: "ACTIVE",
        });
      }

      await recordAudit(tx, {
        tenantId: tenant.id,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "PLATFORM_TENANT_CREATED",
        entityType: "tenant",
        entityId: tenant.id,
        afterState: { name: tenant.name, slug: tenant.slug, status: tenant.status },
        ipAddress: getClientIp(req),
        requestId,
      });

      return tenant;
    });

    return ok(created, { status: 201, requestId });
  } catch (err) {
    return fail(err, requestId);
  }
}
