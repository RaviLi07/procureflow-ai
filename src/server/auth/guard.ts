import { and, eq } from "drizzle-orm";
import type { z } from "zod";
import { uuidSchema, type SessionUser } from "@/lib/contracts/api";
import { ERROR_CODES, ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import {
  PERMISSIONS,
  ROLE_PERMISSION_MATRIX,
  getRoleLabel,
  hasPermission,
  type PermissionKey,
} from "@/lib/contracts/rbac";
import { withSystemDb, withTenantContext, type AppDatabase } from "@/server/db/client";
import {
  memberships,
  permissions,
  rolePermissions,
  roles,
  tenants,
  users,
} from "@/server/db/schema";
import { AppError, getRequestId } from "@/server/http/response";
import { extractTokenFromRequest, verifyCsrf, verifySessionToken } from "./session";

export interface AuthorizedTenantContext {
  user: SessionUser;
  tx: AppDatabase;
  requestId: string;
}

/**
 * Authenticates the request using pf_session cookie or Authorization Bearer token,
 * enforces CSRF for cookie-based mutations, and verifies active user/membership/tenant state in DB.
 */
export async function requireAuth(req: Request): Promise<SessionUser> {
  const { token, source } = extractTokenFromRequest(req);
  if (!token) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, "Authentication required.", 401);
  }

  if (source === "cookie") {
    verifyCsrf(req);
  }

  const payload = await verifySessionToken(token);

  const headerTenantId = req.headers.get("x-tenant-id")?.trim() || null;
  let queryTenantId: string | null = null;
  try {
    queryTenantId = new URL(req.url).searchParams.get("tenantId")?.trim() || null;
  } catch {
    queryTenantId = null;
  }
  const requestedTenantId = headerTenantId ?? queryTenantId;

  if (requestedTenantId !== null) {
    const parsedUuid = uuidSchema.safeParse(requestedTenantId);
    if (!parsedUuid.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid tenantId format.", 400);
    }
  }

  const targetTenantId = requestedTenantId ?? payload.tenantId;

  return withSystemDb(async (db) => {
    const [user] = await db.select().from(users).where(eq(users.id, payload.userId));
    if (!user || !user.isActive) {
      throw new AppError(ERROR_CODES.UNAUTHORIZED, "User account is inactive or does not exist.", 401);
    }

    const [tenant] = await db.select().from(tenants).where(eq(tenants.id, targetTenantId));
    if (!tenant) {
      if (requestedTenantId && !user.isSuperAdmin) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          "You do not have access to the requested tenant.",
          403
        );
      }
      throw new AppError(ERROR_CODES.UNAUTHORIZED, "Active tenant not found.", 401);
    }

    const [membershipRow] = await db
      .select({
        id: memberships.id,
        status: memberships.status,
        departmentId: memberships.departmentId,
        supplierId: memberships.supplierId,
        roleKey: roles.key,
      })
      .from(memberships)
      .innerJoin(roles, eq(memberships.roleId, roles.id))
      .where(and(eq(memberships.userId, user.id), eq(memberships.tenantId, targetTenantId)));

    if (!user.isSuperAdmin) {
      if (!membershipRow) {
        if (requestedTenantId && requestedTenantId !== payload.tenantId) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
            "Cross-tenant access is forbidden for your account.",
            403
          );
        }
        throw new AppError(ERROR_CODES.UNAUTHORIZED, "Tenant membership no longer exists.", 401);
      }

      if (membershipRow.status !== "ACTIVE") {
        throw new AppError(
          ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          "Your membership in this tenant is not active.",
          403
        );
      }

      if (tenant.status !== "ACTIVE") {
        throw new AppError(
          ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          "Tenant organization is currently suspended or inactive.",
          403
        );
      }
    }

    const resolvedRole: RoleKey = user.isSuperAdmin
      ? "SUPER_ADMIN"
      : ROLE_KEYS.includes(membershipRow!.roleKey as RoleKey)
        ? (membershipRow!.roleKey as RoleKey)
        : (() => {
            throw new AppError(ERROR_CODES.FORBIDDEN, "Invalid role configuration.", 403);
          })();

    return {
      userId: user.id,
      email: user.email,
      fullName: user.fullName,
      isSuperAdmin: user.isSuperAdmin,
      tenantId: tenant.id,
      tenantName: tenant.name,
      tenantSlug: tenant.slug,
      role: resolvedRole,
      departmentId: membershipRow?.departmentId ?? null,
      supplierId: membershipRow?.supplierId ?? null,
    };
  });
}

/**
 * Verifies that the authenticated user has at least one required permission.
 */
export function requirePermission(
  user: SessionUser,
  permission: PermissionKey | readonly PermissionKey[]
): void {
  const required = Array.isArray(permission) ? permission : [permission];
  const allowed = required.some((perm) => hasPermission(user.role, perm));
  if (!allowed) {
    throw new AppError(
      ERROR_CODES.FORBIDDEN,
      `Forbidden: missing required permission (${required.join(" or ")}).`,
      403,
      { role: user.role, required }
    );
  }
}

/**
 * Restricts SUPER_ADMIN-only operations explicitly.
 */
export function assertSuperAdmin(user: SessionUser): void {
  if (!user.isSuperAdmin || user.role !== "SUPER_ADMIN") {
    throw new AppError(ERROR_CODES.FORBIDDEN, "Super Admin privileges are required.", 403);
  }
}

/**
 * Enforces department-level scope for DEPARTMENT_MANAGER users.
 */
export function assertDepartmentScope(
  user: SessionUser,
  resourceDepartmentId: string | null | undefined
): void {
  if (user.role === "DEPARTMENT_MANAGER" && user.departmentId) {
    if (!resourceDepartmentId || resourceDepartmentId !== user.departmentId) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
        "Access restricted to resources within your department.",
        403
      );
    }
  }
}

/**
 * Enforces supplier-level scope for SUPPLIER users.
 */
export function assertSupplierScope(
  user: SessionUser,
  resourceSupplierId: string | null | undefined
): void {
  if (user.role === "SUPPLIER") {
    if (!user.supplierId || !resourceSupplierId || resourceSupplierId !== user.supplierId) {
      throw new AppError(
        ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
        "Access restricted to your own supplier records.",
        403
      );
    }
  }
}

/**
 * Authenticates, checks RBAC permission, and executes handler inside an RLS-enforced
 * PostgreSQL transaction via withTenantContext().
 */
export async function withAuthorizedTenant<T>(
  req: Request,
  permissionKey: PermissionKey | readonly PermissionKey[] | null,
  handler: (ctx: AuthorizedTenantContext) => Promise<T>
): Promise<T> {
  const requestId = getRequestId(req);
  const user = await requireAuth(req);
  if (permissionKey !== null) {
    requirePermission(user, permissionKey);
  }
  return withTenantContext(
    {
      tenantId: user.tenantId,
      role: user.role,
      supplierId: user.supplierId,
    },
    (tx) => handler({ user, tx, requestId })
  );
}

/**
 * Safely parses and validates a JSON request body against a Zod schema.
 */
export async function parseJsonBody<T>(
  req: Request,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>
): Promise<T> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid or empty JSON request body.", 400);
  }
  return schema.parse(raw);
}

/**
 * Ensures the 9 system roles, permissions, and role_permissions rows exist idempotently.
 */
export async function ensureSystemRolesAndPermissions(
  tx: AppDatabase
): Promise<Map<RoleKey, string>> {
  const roleMap = new Map<RoleKey, string>();
  for (const roleKey of ROLE_KEYS) {
    const [existing] = await tx.select().from(roles).where(eq(roles.key, roleKey));
    if (existing) {
      roleMap.set(roleKey, existing.id);
    } else {
      const [inserted] = await tx
        .insert(roles)
        .values({
          key: roleKey,
          name: getRoleLabel(roleKey),
          description: `System role: ${getRoleLabel(roleKey)}`,
          isSystem: true,
        })
        .returning();
      roleMap.set(roleKey, inserted.id);
    }
  }

  const existingPerms = await tx.select().from(permissions);
  if (existingPerms.length < PERMISSIONS.length) {
    const permMap = new Map<string, string>(existingPerms.map((p) => [p.key, p.id]));
    for (const permKey of PERMISSIONS) {
      if (!permMap.has(permKey)) {
        const [inserted] = await tx
          .insert(permissions)
          .values({
            key: permKey,
            module: permKey.split(":")[0],
            description: `Permission ${permKey}`,
          })
          .onConflictDoNothing()
          .returning();
        if (inserted) {
          permMap.set(permKey, inserted.id);
        } else {
          const [refetched] = await tx
            .select()
            .from(permissions)
            .where(eq(permissions.key, permKey));
          if (refetched) permMap.set(permKey, refetched.id);
        }
      }
    }

    for (const roleKey of ROLE_KEYS) {
      const roleId = roleMap.get(roleKey)!;
      for (const permKey of ROLE_PERMISSION_MATRIX[roleKey]) {
        const permissionId = permMap.get(permKey);
        if (permissionId) {
          await tx
            .insert(rolePermissions)
            .values({ roleId, permissionId })
            .onConflictDoNothing();
        }
      }
    }
  }

  return roleMap;
}
