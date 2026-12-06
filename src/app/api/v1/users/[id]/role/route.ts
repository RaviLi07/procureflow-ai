import { and, eq, or } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES, ROLE_KEYS } from "@/lib/contracts/enums";
import {
  ensureSystemRolesAndPermissions,
  parseJsonBody,
  withAuthorizedTenant,
} from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { departments, memberships, roles, suppliers, users } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const updateUserRoleSchema = z
  .object({
    roleKey: z.enum(ROLE_KEYS).optional(),
    status: z.enum(["ACTIVE", "SUSPENDED", "INVITED"]).optional(),
    departmentId: z.string().uuid().nullable().optional(),
    supplierId: z.string().uuid().nullable().optional(),
  })
  .refine(
    (data) =>
      data.roleKey !== undefined ||
      data.status !== undefined ||
      data.departmentId !== undefined ||
      data.supplierId !== undefined,
    { message: "At least one field must be provided to update." }
  );

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid user ID.", 400);
    }

    const body = await parseJsonBody(req, updateUserRoleSchema);

    return await withAuthorizedTenant(req, "users:manage", async ({ user, tx }) => {
      const [existing] = await tx
        .select({
          membership: memberships,
          roleKey: roles.key,
          userEmail: users.email,
          userFullName: users.fullName,
        })
        .from(memberships)
        .innerJoin(roles, eq(memberships.roleId, roles.id))
        .innerJoin(users, eq(memberships.userId, users.id))
        .where(
          and(
            eq(memberships.tenantId, user.tenantId),
            or(eq(memberships.userId, parsedId.data), eq(memberships.id, parsedId.data))
          )
        );

      if (!existing) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND,
          "User membership not found in this organization.",
          404
        );
      }

      if (
        (body.roleKey === "SUPER_ADMIN" || existing.roleKey === "SUPER_ADMIN") &&
        !user.isSuperAdmin
      ) {
        throw new AppError(
          ERROR_CODES.FORBIDDEN,
          "Only Super Admin can assign or modify SUPER_ADMIN memberships.",
          403
        );
      }

      const nextRoleKey = body.roleKey ?? existing.roleKey;
      const nextSupplierId =
        body.supplierId !== undefined ? body.supplierId : existing.membership.supplierId;

      if (nextRoleKey === "SUPPLIER" && !nextSupplierId) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          "supplierId is required when roleKey is SUPPLIER.",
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

      let nextRoleId = existing.membership.roleId;
      if (body.roleKey) {
        const roleMap = await ensureSystemRolesAndPermissions(tx);
        nextRoleId = roleMap.get(body.roleKey) ?? nextRoleId;
      }

      const [updated] = await tx
        .update(memberships)
        .set({
          roleId: nextRoleId,
          ...(body.status !== undefined ? { status: body.status } : {}),
          ...(body.departmentId !== undefined ? { departmentId: body.departmentId } : {}),
          ...(body.supplierId !== undefined ? { supplierId: body.supplierId } : {}),
          updatedAt: new Date(),
        })
        .where(eq(memberships.id, existing.membership.id))
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "USER_ROLE_UPDATED",
        entityType: "membership",
        entityId: existing.membership.id,
        beforeState: {
          roleKey: existing.roleKey,
          status: existing.membership.status,
          departmentId: existing.membership.departmentId,
          supplierId: existing.membership.supplierId,
        },
        afterState: {
          roleKey: nextRoleKey,
          status: updated.status,
          departmentId: updated.departmentId,
          supplierId: updated.supplierId,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(
        {
          membershipId: updated.id,
          userId: updated.userId,
          email: existing.userEmail,
          fullName: existing.userFullName,
          roleKey: nextRoleKey,
          status: updated.status,
          departmentId: updated.departmentId,
          supplierId: updated.supplierId,
        },
        { requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
