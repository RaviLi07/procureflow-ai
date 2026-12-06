import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { ERROR_CODES, ROLE_KEYS } from "@/lib/contracts/enums";
import {
  ensureSystemRolesAndPermissions,
  parseJsonBody,
  withAuthorizedTenant,
} from "@/server/auth/guard";
import { generateSecureToken, hashPassword, hashToken } from "@/server/auth/password";
import { getClientIp } from "@/server/auth/rate-limit";
import { departments, memberships, suppliers, users } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const inviteUserSchema = z.object({
  email: z.string().trim().email(),
  fullName: z.string().trim().min(2).max(120),
  roleKey: z.enum(ROLE_KEYS),
  departmentId: z.string().uuid().optional().nullable(),
  supplierId: z.string().uuid().optional().nullable(),
  phone: z.string().trim().max(30).optional().nullable(),
  password: z.string().min(8).max(128).optional(),
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const body = await parseJsonBody(req, inviteUserSchema);
    const email = body.email.toLowerCase();

    return await withAuthorizedTenant(req, "users:manage", async ({ user, tx }) => {
      if (body.roleKey === "SUPER_ADMIN" && !user.isSuperAdmin) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN,
          "Only Super Admin can assign the SUPER_ADMIN role.",
          403
        );
      }

      if (body.roleKey === "SUPPLIER" && !body.supplierId) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          "supplierId is required when inviting a SUPPLIER user.",
          400
        );
      }

      if (body.departmentId) {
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
      }

      if (body.supplierId) {
        const [sup] = await tx
          .select({ id: suppliers.id })
          .from(suppliers)
          .where(
            and(
              eq(suppliers.id, body.supplierId),
              eq(suppliers.tenantId, user.tenantId)
            )
          );
        if (!sup) {
          throw new AppError(
            ERROR_CODES.NOT_FOUND,
            "Supplier not found in this organization.",
            404
          );
        }
      }

      const roleMap = await ensureSystemRolesAndPermissions(tx);
      const roleId = roleMap.get(body.roleKey);
      if (!roleId) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Target role not found.", 404);
      }

      let [targetUser] = await tx.select().from(users).where(eq(users.email, email));
      let rawInviteToken: string | null = null;
      let inviteTokenHash: string | null = null;
      let membershipStatus = "ACTIVE";

      if (!targetUser) {
        const initialPassword = body.password ?? generateSecureToken(32);
        const passwordHash = await hashPassword(initialPassword);
        const [createdUser] = await tx
          .insert(users)
          .values({
            email,
            passwordHash,
            fullName: body.fullName,
            phone: body.phone ?? null,
            isSuperAdmin: false,
            isActive: true,
          })
          .returning();
        targetUser = createdUser;

        if (!body.password) {
          rawInviteToken = generateSecureToken(32);
          inviteTokenHash = hashToken(rawInviteToken);
          membershipStatus = "INVITED";
        }
      } else {
        const [existingMembership] = await tx
          .select({ id: memberships.id })
          .from(memberships)
          .where(
            and(
              eq(memberships.tenantId, user.tenantId),
              eq(memberships.userId, targetUser.id)
            )
          );
        if (existingMembership) {
          throw new AppError(
            ERROR_CODES.DUPLICATE_DOCUMENT,
            "User already has a membership in this organization.",
            409
          );
        }
      }

      const [membership] = await tx
        .insert(memberships)
        .values({
          tenantId: user.tenantId,
          userId: targetUser.id,
          roleId,
          departmentId: body.departmentId ?? null,
          supplierId: body.supplierId ?? null,
          status: membershipStatus,
          inviteTokenHash,
          invitedBy: user.userId,
        })
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "USER_INVITED",
        entityType: "membership",
        entityId: membership.id,
        afterState: {
          email: targetUser.email,
          roleKey: body.roleKey,
          status: membership.status,
          departmentId: membership.departmentId,
          supplierId: membership.supplierId,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(
        {
          membershipId: membership.id,
          userId: targetUser.id,
          email: targetUser.email,
          fullName: targetUser.fullName,
          roleKey: body.roleKey,
          status: membership.status,
          departmentId: membership.departmentId,
          supplierId: membership.supplierId,
          ...(rawInviteToken ? { inviteToken: rawInviteToken } : {}),
        },
        { status: 201, requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
