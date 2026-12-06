import { and, eq } from "drizzle-orm";
import { z } from "zod";
import type { SessionUser } from "@/lib/contracts/api";
import { ERROR_CODES, ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import { ROLE_PERMISSION_MATRIX } from "@/lib/contracts/rbac";
import { parseJsonBody } from "@/server/auth/guard";
import { verifyPassword } from "@/server/auth/password";
import { assertRateLimit, getClientIp } from "@/server/auth/rate-limit";
import { setSessionCookie, signSessionToken } from "@/server/auth/session";
import { withSystemDb } from "@/server/db/client";
import { memberships, roles, tenants, users } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const loginSchema = z.object({
  email: z.string().trim().email(),
  password: z.string().min(1),
  tenantSlug: z.string().trim().min(1).optional(),
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const ip = getClientIp(req);
    const body = await parseJsonBody(req, loginSchema);
    const email = body.email.toLowerCase();

    assertRateLimit(`login:${ip}:${email}`, 10, 60_000);
    assertRateLimit(`login:ip:${ip}`, 60, 60_000);

    const outcome = await withSystemDb(async (tx) => {
      const [user] = await tx.select().from(users).where(eq(users.email, email));
      if (!user || !user.isActive) {
        await recordAudit(tx, {
          tenantId: null,
          actorUserId: user?.id ?? null,
          actorRole: null,
          action: "AUTH_LOGIN_FAILED",
          entityType: "user",
          entityId: user?.id ?? null,
          afterState: { email, reason: "user_not_found_or_inactive" },
          ipAddress: ip,
          requestId,
        });
        return {
          ok: false as const,
          code: ERROR_CODES.UNAUTHORIZED,
          status: 401,
          message: "Invalid email or password.",
        };
      }

      const validPassword = await verifyPassword(body.password, user.passwordHash);
      if (!validPassword) {
        await recordAudit(tx, {
          tenantId: null,
          actorUserId: user.id,
          actorRole: null,
          action: "AUTH_LOGIN_FAILED",
          entityType: "user",
          entityId: user.id,
          afterState: { email, reason: "invalid_password" },
          ipAddress: ip,
          requestId,
        });
        return {
          ok: false as const,
          code: ERROR_CODES.UNAUTHORIZED,
          status: 401,
          message: "Invalid email or password.",
        };
      }

      let activeTenant: typeof tenants.$inferSelect | undefined;
      let resolvedRole: RoleKey = "SUPPLIER";
      let departmentId: string | null = null;
      let supplierId: string | null = null;

      if (body.tenantSlug) {
        const slug = body.tenantSlug.toLowerCase();
        const [tenant] = await tx.select().from(tenants).where(eq(tenants.slug, slug));
        if (!tenant) {
          return {
            ok: false as const,
            code: ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
            status: 403,
            message: "Requested organization was not found.",
          };
        }

        const [membership] = await tx
          .select({
            status: memberships.status,
            departmentId: memberships.departmentId,
            supplierId: memberships.supplierId,
            roleKey: roles.key,
          })
          .from(memberships)
          .innerJoin(roles, eq(memberships.roleId, roles.id))
          .where(and(eq(memberships.userId, user.id), eq(memberships.tenantId, tenant.id)));

        if (!user.isSuperAdmin) {
          if (!membership || membership.status !== "ACTIVE") {
            return {
              ok: false as const,
              code: ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
              status: 403,
              message: "You do not have active access to this organization.",
            };
          }
          if (tenant.status !== "ACTIVE") {
            return {
              ok: false as const,
              code: ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
              status: 403,
              message: "Organization account is not active.",
            };
          }
          if (!ROLE_KEYS.includes(membership.roleKey as RoleKey)) {
            return {
              ok: false as const,
              code: ERROR_CODES.FORBIDDEN,
              status: 403,
              message: "Invalid role assignment.",
            };
          }
          resolvedRole = membership.roleKey as RoleKey;
        } else {
          resolvedRole = "SUPER_ADMIN";
        }

        activeTenant = tenant;
        departmentId = membership?.departmentId ?? null;
        supplierId = membership?.supplierId ?? null;
      } else {
        const userMemberships = await tx
          .select({
            status: memberships.status,
            departmentId: memberships.departmentId,
            supplierId: memberships.supplierId,
            roleKey: roles.key,
            tenant: tenants,
          })
          .from(memberships)
          .innerJoin(tenants, eq(memberships.tenantId, tenants.id))
          .innerJoin(roles, eq(memberships.roleId, roles.id))
          .where(eq(memberships.userId, user.id));

        const activeMembership = userMemberships.find(
          (m) => m.status === "ACTIVE" && (user.isSuperAdmin || m.tenant.status === "ACTIVE")
        );

        if (activeMembership) {
          activeTenant = activeMembership.tenant;
          resolvedRole = user.isSuperAdmin
            ? "SUPER_ADMIN"
            : (activeMembership.roleKey as RoleKey);
          departmentId = activeMembership.departmentId;
          supplierId = activeMembership.supplierId;
        } else if (user.isSuperAdmin) {
          const [firstTenant] = await tx.select().from(tenants);
          if (!firstTenant) {
            return {
              ok: false as const,
              code: ERROR_CODES.NOT_FOUND,
              status: 404,
              message: "No tenant exists on platform yet.",
            };
          }
          activeTenant = firstTenant;
          resolvedRole = "SUPER_ADMIN";
        } else {
          return {
            ok: false as const,
            code: ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
            status: 403,
            message: "No active organization membership found for this account.",
          };
        }
      }

      await tx
        .update(users)
        .set({ lastLoginAt: new Date(), updatedAt: new Date() })
        .where(eq(users.id, user.id));

      await recordAudit(tx, {
        tenantId: activeTenant.id,
        actorUserId: user.id,
        actorRole: resolvedRole,
        action: "AUTH_LOGIN",
        entityType: "user",
        entityId: user.id,
        afterState: { tenantId: activeTenant.id, role: resolvedRole },
        ipAddress: ip,
        requestId,
      });

      const sessionUser: SessionUser = {
        userId: user.id,
        email: user.email,
        fullName: user.fullName,
        isSuperAdmin: user.isSuperAdmin,
        tenantId: activeTenant.id,
        tenantName: activeTenant.name,
        tenantSlug: activeTenant.slug,
        role: resolvedRole,
        departmentId,
        supplierId,
      };

      return { ok: true as const, sessionUser };
    });

    if (!outcome.ok) {
      throw new AppError(outcome.code, outcome.message, outcome.status);
    }

    const token = await signSessionToken({
      userId: outcome.sessionUser.userId,
      email: outcome.sessionUser.email,
      tenantId: outcome.sessionUser.tenantId,
      role: outcome.sessionUser.role,
      isSuperAdmin: outcome.sessionUser.isSuperAdmin,
    });

    const res = ok(
      {
        user: outcome.sessionUser,
        permissions: ROLE_PERMISSION_MATRIX[outcome.sessionUser.role],
        token,
      },
      { requestId }
    );
    return setSessionCookie(res, token);
  } catch (err) {
    return fail(err, requestId);
  }
}
