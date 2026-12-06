import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import {
  assertSupplierScope,
  parseJsonBody,
  requirePermission,
  withAuthorizedTenant,
} from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { documentRecords, supplierDocuments, suppliers } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const stringRecordSchema = z.record(
  z.union([z.string(), z.number(), z.boolean()]).transform((v) => String(v))
);

const supplierSelfUpdateSchema = z
  .object({
    tradeName: z.string().trim().max(200).optional().nullable(),
    email: z.string().trim().email().max(200).optional(),
    phone: z.string().trim().max(30).optional().nullable(),
    addresses: z.array(stringRecordSchema).optional(),
    bankDetails: stringRecordSchema.optional(),
  })
  .strict();

const supplierAdminUpdateSchema = z.object({
  legalName: z.string().trim().min(2).max(200).optional(),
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
  email: z.string().trim().email().max(200).optional(),
  phone: z.string().trim().max(30).optional().nullable(),
  categories: z.array(z.string().trim().min(1).max(80)).optional(),
  addresses: z.array(stringRecordSchema).optional(),
  bankDetails: stringRecordSchema.optional(),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).optional(),
});

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    if (!uuidSchema.safeParse(id).success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid supplier id.", 400);
    }

    return await withAuthorizedTenant(req, "suppliers:read", async ({ user, tx }) => {
      assertSupplierScope(user, id);

      const [supplier] = await tx
        .select()
        .from(suppliers)
        .where(and(eq(suppliers.id, id), eq(suppliers.tenantId, user.tenantId)));

      if (!supplier) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Supplier not found.", 404);
      }

      const docs = await tx
        .select({
          id: supplierDocuments.id,
          supplierId: supplierDocuments.supplierId,
          documentType: supplierDocuments.documentType,
          documentRecordId: supplierDocuments.documentRecordId,
          verifiedBy: supplierDocuments.verifiedBy,
          verifiedAt: supplierDocuments.verifiedAt,
          expiryDate: supplierDocuments.expiryDate,
          createdAt: supplierDocuments.createdAt,
          fileName: documentRecords.fileName,
          mimeType: documentRecords.mimeType,
          fileSizeBytes: documentRecords.fileSizeBytes,
          sha256Checksum: documentRecords.sha256Checksum,
          storageKey: documentRecords.storageKey,
          uploadedBy: documentRecords.uploadedBy,
        })
        .from(supplierDocuments)
        .innerJoin(documentRecords, eq(supplierDocuments.documentRecordId, documentRecords.id))
        .where(
          and(
            eq(supplierDocuments.tenantId, user.tenantId),
            eq(supplierDocuments.supplierId, id)
          )
        )
        .orderBy(desc(supplierDocuments.createdAt));

      return ok({ ...supplier, documents: docs }, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    if (!uuidSchema.safeParse(id).success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid supplier id.", 400);
    }

    return await withAuthorizedTenant(req, null, async ({ user, tx }) => {
      if (user.role === "SUPPLIER") {
        requirePermission(user, "suppliers:read");
        assertSupplierScope(user, id);

        let raw: unknown;
        try {
          raw = await req.json();
        } catch {
          throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid or empty JSON request body.", 400);
        }

        const parsedSelf = supplierSelfUpdateSchema.safeParse(raw);
        if (!parsedSelf.success) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN,
            "Suppliers may only update contact and address profile fields (tradeName, email, phone, addresses, bankDetails).",
            403,
            parsedSelf.error.flatten()
          );
        }

        const [existing] = await tx
          .select()
          .from(suppliers)
          .where(and(eq(suppliers.id, id), eq(suppliers.tenantId, user.tenantId)));
        if (!existing) {
          throw new AppError(ERROR_CODES.NOT_FOUND, "Supplier not found.", 404);
        }

        const body = parsedSelf.data;
        const [updated] = await tx
          .update(suppliers)
          .set({
            ...(body.tradeName !== undefined ? { tradeName: body.tradeName } : {}),
            ...(body.email !== undefined ? { email: body.email.toLowerCase() } : {}),
            ...(body.phone !== undefined ? { phone: body.phone } : {}),
            ...(body.addresses !== undefined ? { addresses: body.addresses } : {}),
            ...(body.bankDetails !== undefined ? { bankDetails: body.bankDetails } : {}),
            updatedAt: new Date(),
          })
          .where(and(eq(suppliers.id, id), eq(suppliers.tenantId, user.tenantId)))
          .returning();

        await recordAudit(tx, {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          actorRole: user.role,
          action: "SUPPLIER_PROFILE_UPDATED",
          entityType: "SUPPLIER",
          entityId: id,
          beforeState: {
            tradeName: existing.tradeName,
            email: existing.email,
            phone: existing.phone,
            addresses: existing.addresses,
          },
          afterState: {
            tradeName: updated.tradeName,
            email: updated.email,
            phone: updated.phone,
            addresses: updated.addresses,
          },
          ipAddress: getClientIp(req),
          requestId,
        });

        return ok(updated, { requestId });
      }

      requirePermission(user, "suppliers:manage");
      const body = await parseJsonBody(req, supplierAdminUpdateSchema);

      const [existing] = await tx
        .select()
        .from(suppliers)
        .where(and(eq(suppliers.id, id), eq(suppliers.tenantId, user.tenantId)));
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Supplier not found.", 404);
      }

      const [updated] = await tx
        .update(suppliers)
        .set({
          ...(body.legalName !== undefined ? { legalName: body.legalName } : {}),
          ...(body.tradeName !== undefined ? { tradeName: body.tradeName } : {}),
          ...(body.gstin !== undefined ? { gstin: body.gstin || null } : {}),
          ...(body.pan !== undefined ? { pan: body.pan || null } : {}),
          ...(body.email !== undefined ? { email: body.email.toLowerCase() } : {}),
          ...(body.phone !== undefined ? { phone: body.phone } : {}),
          ...(body.categories !== undefined
            ? {
                categories: Array.from(
                  new Set(body.categories.map((c) => c.trim()).filter(Boolean))
                ),
              }
            : {}),
          ...(body.addresses !== undefined ? { addresses: body.addresses } : {}),
          ...(body.bankDetails !== undefined ? { bankDetails: body.bankDetails } : {}),
          ...(body.paymentTermsDays !== undefined
            ? { paymentTermsDays: body.paymentTermsDays }
            : {}),
          updatedAt: new Date(),
        })
        .where(and(eq(suppliers.id, id), eq(suppliers.tenantId, user.tenantId)))
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "SUPPLIER_UPDATED",
        entityType: "SUPPLIER",
        entityId: id,
        beforeState: {
          legalName: existing.legalName,
          gstin: existing.gstin,
          pan: existing.pan,
          paymentTermsDays: existing.paymentTermsDays,
        },
        afterState: {
          legalName: updated.legalName,
          gstin: updated.gstin,
          pan: updated.pan,
          paymentTermsDays: updated.paymentTermsDays,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(updated, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
