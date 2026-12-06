import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { paginationQuerySchema } from "@/lib/contracts/api";
import { ERROR_CODES, SUPPLIER_VERIFICATION_STATUSES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { suppliers } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const stringRecordSchema = z.record(
  z.union([z.string(), z.number(), z.boolean()]).transform((v) => String(v))
);

const createSupplierSchema = z.object({
  supplierCode: z.string().trim().min(2).max(40).optional(),
  legalName: z.string().trim().min(2).max(200),
  tradeName: z.string().trim().max(200).optional().nullable(),
  gstin: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => v === "" || /^[A-Z0-9]{10,20}$/.test(v), {
      message: "GSTIN must be 10-20 alphanumeric characters.",
    })
    .optional()
    .nullable(),
  pan: z
    .string()
    .trim()
    .transform((v) => v.toUpperCase())
    .refine((v) => v === "" || /^[A-Z0-9]{5,20}$/.test(v), {
      message: "PAN must be 5-20 alphanumeric characters.",
    })
    .optional()
    .nullable(),
  email: z.string().trim().email().max(200),
  phone: z.string().trim().max(30).optional().nullable(),
  categories: z.array(z.string().trim().min(1).max(80)).default([]),
  addresses: z.array(stringRecordSchema).default([]),
  bankDetails: stringRecordSchema.default({}),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).default(30),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "suppliers:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      // SUPPLIER role is strictly scoped to their own supplier profile
      if (user.role === "SUPPLIER") {
        if (!user.supplierId) {
          return ok([], {
            requestId,
            pagination: { page, pageSize, total: 0 },
          });
        }
        const rows = await tx
          .select()
          .from(suppliers)
          .where(and(eq(suppliers.tenantId, user.tenantId), eq(suppliers.id, user.supplierId)));

        return ok(rows, {
          requestId,
          pagination: { page: 1, pageSize, total: rows.length },
        });
      }

      const verificationStatus = url.searchParams.get("verificationStatus")?.trim() || null;
      const category = url.searchParams.get("category")?.trim() || null;

      if (
        verificationStatus &&
        !(SUPPLIER_VERIFICATION_STATUSES as readonly string[]).includes(verificationStatus)
      ) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          "Invalid verificationStatus filter.",
          400
        );
      }

      const conditions: SQL[] = [eq(suppliers.tenantId, user.tenantId)];
      if (verificationStatus) {
        conditions.push(eq(suppliers.verificationStatus, verificationStatus));
      }
      if (category) {
        conditions.push(
          sql`${suppliers.categories} @> ${JSON.stringify([category])}::jsonb`
        );
      }
      if (search) {
        const searchCond = or(
          ilike(suppliers.supplierCode, `%${search}%`),
          ilike(suppliers.legalName, `%${search}%`),
          ilike(suppliers.tradeName, `%${search}%`),
          ilike(suppliers.gstin, `%${search}%`),
          ilike(suppliers.pan, `%${search}%`),
          ilike(suppliers.email, `%${search}%`)
        );
        if (searchCond) conditions.push(searchCond);
      }

      const whereClause = and(...conditions);

      const [{ count: total }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(suppliers)
        .where(whereClause);

      const rows = await tx
        .select()
        .from(suppliers)
        .where(whereClause)
        .orderBy(desc(suppliers.createdAt))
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

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const body = await parseJsonBody(req, createSupplierSchema);

    return await withAuthorizedTenant(req, "suppliers:manage", async ({ user, tx }) => {
      let supplierCode = body.supplierCode ? body.supplierCode.toUpperCase() : "";

      if (!supplierCode) {
        const [{ count }] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(suppliers)
          .where(eq(suppliers.tenantId, user.tenantId));
        let seq = count + 1;
        while (true) {
          const candidate = `SUP-${String(seq).padStart(4, "0")}`;
          const [collision] = await tx
            .select({ id: suppliers.id })
            .from(suppliers)
            .where(and(eq(suppliers.tenantId, user.tenantId), eq(suppliers.supplierCode, candidate)));
          if (!collision) {
            supplierCode = candidate;
            break;
          }
          seq += 1;
        }
      } else {
        const [existing] = await tx
          .select({ id: suppliers.id })
          .from(suppliers)
          .where(
            and(
              eq(suppliers.tenantId, user.tenantId),
              eq(suppliers.supplierCode, supplierCode)
            )
          );
        if (existing) {
          throw new AppError(
            ERROR_CODES.DUPLICATE_DOCUMENT,
            `Supplier code '${supplierCode}' already exists in this organization.`,
            409
          );
        }
      }

      const normalizedCategories = Array.from(
        new Set(body.categories.map((c) => c.trim()).filter(Boolean))
      );

      const [created] = await tx
        .insert(suppliers)
        .values({
          tenantId: user.tenantId,
          supplierCode,
          legalName: body.legalName,
          tradeName: body.tradeName || null,
          gstin: body.gstin || null,
          pan: body.pan || null,
          email: body.email.toLowerCase(),
          phone: body.phone || null,
          categories: normalizedCategories,
          addresses: body.addresses,
          bankDetails: body.bankDetails,
          paymentTermsDays: body.paymentTermsDays,
          verificationStatus: "PENDING",
        })
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "SUPPLIER_REGISTERED",
        entityType: "SUPPLIER",
        entityId: created.id,
        afterState: {
          supplierCode: created.supplierCode,
          legalName: created.legalName,
          gstin: created.gstin,
          pan: created.pan,
          verificationStatus: created.verificationStatus,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(created, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
