import { eq } from "drizzle-orm";
import { z } from "zod";
import type { SessionUser } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { ROLE_PERMISSION_MATRIX } from "@/lib/contracts/rbac";
import { ensureSystemRolesAndPermissions, parseJsonBody } from "@/server/auth/guard";
import { generateSecureToken, hashPassword } from "@/server/auth/password";
import { assertRateLimit, getClientIp } from "@/server/auth/rate-limit";
import { setSessionCookie, signSessionToken } from "@/server/auth/session";
import { withSystemDb } from "@/server/db/client";
import { departments, memberships, tenants, users, warehouses } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const registerSchema = z.object({
  companyName: z.string().trim().min(2).max(150),
  tenantSlug: z
    .string()
    .trim()
    .min(2)
    .max(60)
    .regex(/^[a-z0-9-]+$/, "Slug must contain lowercase letters, numbers, and hyphens only.")
    .optional(),
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email(),
  password: z.string().min(8).max(128),
  phone: z.string().trim().max(30).optional(),
  gstin: z.string().trim().max(20).optional(),
  pan: z.string().trim().max(20).optional(),
  currency: z.string().trim().length(3).default("INR"),
});

function toSlug(input: string): string {
  return (
    input
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 50) || "org"
  );
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const ip = getClientIp(req);
    assertRateLimit(`register:${ip}`, 10, 60_000);

    const body = await parseJsonBody(req, registerSchema);
    const email = body.email.toLowerCase();
    const explicitSlug = body.tenantSlug?.toLowerCase();
    let slug = explicitSlug ?? toSlug(body.companyName);

    const passwordHash = await hashPassword(body.password);

    const sessionUser = await withSystemDb(async (tx) => {
      const [existingUser] = await tx.select().from(users).where(eq(users.email, email));
      if (existingUser) {
        throw new AppError(
          ERROR_CODES.DUPLICATE_DOCUMENT,
          "An account with this email already exists.",
          409
        );
      }

      const [existingSlug] = await tx.select().from(tenants).where(eq(tenants.slug, slug));
      if (existingSlug) {
        if (explicitSlug) {
          throw new AppError(
            ERROR_CODES.DUPLICATE_DOCUMENT,
            "Organization slug is already taken.",
            409
          );
        }
        slug = `${slug}-${generateSecureToken(3)}`;
      }

      const roleMap = await ensureSystemRolesAndPermissions(tx);
      const companyAdminRoleId = roleMap.get("COMPANY_ADMIN")!;

      const [tenant] = await tx
        .insert(tenants)
        .values({
          name: body.companyName,
          slug,
          gstin: body.gstin ?? null,
          pan: body.pan ?? null,
          currency: (body.currency ?? "INR").toUpperCase(),
          status: "ACTIVE",
          settings: { approvalAutoEscalateHours: 48, threeWayMatchTolerancePct: 0 },
        })
        .returning();

      const [user] = await tx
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

      const [dept] = await tx
        .insert(departments)
        .values({
          tenantId: tenant.id,
          code: "OPS",
          name: "General Operations",
          managerUserId: user.id,
          isActive: true,
        })
        .returning();

      await tx.insert(warehouses).values({
        tenantId: tenant.id,
        code: "WH-MAIN-01",
        name: "Main Warehouse",
        managerUserId: user.id,
        isActive: true,
      });

      await tx.insert(memberships).values({
        tenantId: tenant.id,
        userId: user.id,
        roleId: companyAdminRoleId,
        departmentId: dept.id,
        status: "ACTIVE",
      });

      await recordAudit(tx, {
        tenantId: tenant.id,
        actorUserId: user.id,
        actorRole: "COMPANY_ADMIN",
        action: "TENANT_REGISTERED",
        entityType: "tenant",
        entityId: tenant.id,
        afterState: { tenantSlug: tenant.slug, adminEmail: user.email },
        ipAddress: ip,
        requestId,
      });

      const createdSession: SessionUser = {
        userId: user.id,
        email: user.email,
        fullName: user.fullName,
        isSuperAdmin: false,
        tenantId: tenant.id,
        tenantName: tenant.name,
        tenantSlug: tenant.slug,
        role: "COMPANY_ADMIN",
        departmentId: dept.id,
        supplierId: null,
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
        permissions: ROLE_PERMISSION_MATRIX.COMPANY_ADMIN,
        token,
      },
      { status: 201, requestId }
    );
    return setSessionCookie(res, token);
  } catch (err) {
    return fail(err, requestId);
  }
}
