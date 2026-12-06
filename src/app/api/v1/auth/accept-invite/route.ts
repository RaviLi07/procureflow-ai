import { eq } from "drizzle-orm";
import { z } from "zod";
import type { SessionUser } from "@/lib/contracts/api";
import { ERROR_CODES, ROLE_KEYS, type RoleKey } from "@/lib/contracts/enums";
import { ROLE_PERMISSION_MATRIX } from "@/lib/contracts/rbac";
import { parseJsonBody } from "@/server/auth/guard";
import { hashPassword, hashToken } from "@/server/auth/password";
import { assertRateLimit, getClientIp } from "@/server/auth/rate-limit";
import { setSessionCookie, signSessionToken } from "@/server/auth/session";
import { withSystemDb } from "@/server/db/client";
import { memberships, roles, tenants, users } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const acceptInviteSchema = z.object({
  token: z.string().trim().min(16),
  password: z.string().min(8).max(128),
  fullName: z.string().trim().min(2).max(120).optional(),
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const ip = getClientIp(req);
    assertRateLimit(`accept-invite:${ip}`, 15, 60_000);

    const body = await parseJsonBody(req, acceptInviteSchema);
    const inviteTokenHash = hashToken(body.token);
    const passwordHash = await hashPassword(body.password);

    const sessionUser = await withSystemDb(async (tx) => {
      const [row] = await tx
        .select({
          membership: memberships,
          user: users,
          tenant: tenants,
          role: roles,
        })
        .from(memberships)
        .innerJoin(users, eq(memberships.userId, users.id))
        .innerJoin(tenants, eq(memberships.tenantId, tenants.id))
        .innerJoin(roles, eq(memberships.roleId, roles.id))
        .where(eq(memberships.inviteTokenHash, inviteTokenHash));

      if (!row) {
        throw new AppError(
          ERROR_CODES.UNAUTHORIZED,
          "Invalid or expired invitation token.",
          400
        );
      }

      if (row.tenant.status !== "ACTIVE") {
        throw new AppError(
          ERROR_CODES.FORBIDDEN_TENANT_ACCESS,
          "Organization is not active.",
          403
        );
      }

      await tx
        .update(users)
        .set({
          passwordHash,
          isActive: true,
          ...(body.fullName ? { fullName: body.fullName } : {}),
          lastLoginAt: new Date(),
          updatedAt: new Date(),
        })
        .where(eq(users.id, row.user.id));

      await tx
        .update(memberships)
        .set({
          status: "ACTIVE",
          inviteTokenHash: null,
          updatedAt: new Date(),
        })
        .where(eq(memberships.id, row.membership.id));

      const roleKey = ROLE_KEYS.includes(row.role.key as RoleKey)
        ? (row.role.key as RoleKey)
        : "PURCHASE_EXECUTIVE";

      await recordAudit(tx, {
        tenantId: row.tenant.id,
        actorUserId: row.user.id,
        actorRole: roleKey,
        action: "INVITE_ACCEPTED",
        entityType: "membership",
        entityId: row.membership.id,
        afterState: { status: "ACTIVE", roleKey },
        ipAddress: ip,
        requestId,
      });

      const createdSession: SessionUser = {
        userId: row.user.id,
        email: row.user.email,
        fullName: body.fullName ?? row.user.fullName,
        isSuperAdmin: row.user.isSuperAdmin,
        tenantId: row.tenant.id,
        tenantName: row.tenant.name,
        tenantSlug: row.tenant.slug,
        role: row.user.isSuperAdmin ? "SUPER_ADMIN" : roleKey,
        departmentId: row.membership.departmentId,
        supplierId: row.membership.supplierId,
      };

      return createdSession;
    });

    const token = await signSessionToken({
      userId: sessionUser.userId,
      email: sessionUser.email,
      tenantId: sessionUser.tenantId,
      role: sessionUser.role,
      isSuperAdmin: sessionUser.isSuperAdmin,
    });

    const res = ok(
      {
        user: sessionUser,
        permissions: ROLE_PERMISSION_MATRIX[sessionUser.role],
        token,
      },
      { requestId }
    );
    return setSessionCookie(res, token);
  } catch (err) {
    return fail(err, requestId);
  }
}
