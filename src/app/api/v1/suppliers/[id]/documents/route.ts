import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { hasPermission } from "@/lib/contracts/rbac";
import {
  assertSupplierScope,
  requirePermission,
  withAuthorizedTenant,
} from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { documentRecords, supplierDocuments, suppliers } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

const attachDocJsonSchema = z.object({
  documentType: z.string().trim().min(2).max(80),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(3).max(120).default("application/pdf"),
  fileSizeBytes: z.coerce.number().int().min(1).max(50 * 1024 * 1024).default(1024),
  sha256Checksum: z.string().trim().min(16).max(128).optional(),
  storageKey: z.string().trim().min(3).max(500).optional(),
  contentBase64: z.string().optional(),
  expiryDate: z
    .string()
    .trim()
    .refine((v) => v === "" || !Number.isNaN(Date.parse(v)), {
      message: "Invalid expiryDate format.",
    })
    .optional()
    .nullable(),
  markVerified: z.boolean().optional(),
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
        .select({ id: suppliers.id })
        .from(suppliers)
        .where(and(eq(suppliers.id, id), eq(suppliers.tenantId, user.tenantId)));
      if (!supplier) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Supplier not found.", 404);
      }

      const rows = await tx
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

      return ok(rows, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function POST(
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
      } else {
        requirePermission(user, ["suppliers:manage", "suppliers:verify"]);
      }

      const [supplier] = await tx
        .select({ id: suppliers.id, supplierCode: suppliers.supplierCode })
        .from(suppliers)
        .where(and(eq(suppliers.id, id), eq(suppliers.tenantId, user.tenantId)));
      if (!supplier) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Supplier not found.", 404);
      }

      const contentType = req.headers.get("content-type") ?? "";
      let parsed: z.infer<typeof attachDocJsonSchema>;

      if (contentType.includes("multipart/form-data")) {
        const formData = await req.formData();
        const fileEntry = formData.get("file");
        const docTypeEntry = String(formData.get("documentType") ?? "").trim();
        const expiryEntry = formData.get("expiryDate");
        const markVerifiedEntry = formData.get("markVerified") === "true";

        if (!(fileEntry instanceof File)) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            "File upload is required in multipart/form-data.",
            400
          );
        }

        const buffer = Buffer.from(await fileEntry.arrayBuffer());
        const checksum = crypto.createHash("sha256").update(buffer).digest("hex");
        parsed = attachDocJsonSchema.parse({
          documentType: docTypeEntry || "OTHER",
          fileName: fileEntry.name || "compliance-document.pdf",
          mimeType: fileEntry.type || "application/octet-stream",
          fileSizeBytes: Math.max(1, buffer.byteLength),
          sha256Checksum: checksum,
          expiryDate: typeof expiryEntry === "string" && expiryEntry.trim() ? expiryEntry.trim() : null,
          markVerified: markVerifiedEntry,
        });
      } else {
        let raw: unknown;
        try {
          raw = await req.json();
        } catch {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            "Invalid or empty JSON request body.",
            400
          );
        }
        parsed = attachDocJsonSchema.parse(raw);
      }

      let sha256 = parsed.sha256Checksum;
      let fileSizeBytes = parsed.fileSizeBytes;
      if (parsed.contentBase64) {
        const buf = Buffer.from(parsed.contentBase64, "base64");
        sha256 = crypto.createHash("sha256").update(buf).digest("hex");
        fileSizeBytes = Math.max(1, buf.byteLength);
      }
      if (!sha256) {
        sha256 = crypto
          .createHash("sha256")
          .update(`${user.tenantId}:${id}:${parsed.documentType}:${parsed.fileName}:${Date.now()}`)
          .digest("hex");
      }

      const safeFileName = parsed.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
      const storageKey =
        parsed.storageKey ??
        `tenants/${user.tenantId}/suppliers/${id}/${crypto.randomUUID()}-${safeFileName}`;

      const normalizedExpiry =
        parsed.expiryDate && parsed.expiryDate.trim().length > 0
          ? new Date(parsed.expiryDate).toISOString().slice(0, 10)
          : null;

      const canVerifyDoc =
        parsed.markVerified === true && hasPermission(user.role, "suppliers:verify");

      const [docRecord] = await tx
        .insert(documentRecords)
        .values({
          tenantId: user.tenantId,
          entityType: "SUPPLIER",
          entityId: id,
          fileName: parsed.fileName,
          mimeType: parsed.mimeType,
          fileSizeBytes,
          sha256Checksum: sha256,
          storageKey,
          uploadedBy: user.userId,
        })
        .returning();

      const [supDoc] = await tx
        .insert(supplierDocuments)
        .values({
          tenantId: user.tenantId,
          supplierId: id,
          documentType: parsed.documentType.toUpperCase(),
          documentRecordId: docRecord.id,
          verifiedBy: canVerifyDoc ? user.userId : null,
          verifiedAt: canVerifyDoc ? new Date() : null,
          expiryDate: normalizedExpiry,
        })
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "SUPPLIER_DOCUMENT_ATTACHED",
        entityType: "SUPPLIER",
        entityId: id,
        afterState: {
          supplierDocumentId: supDoc.id,
          documentRecordId: docRecord.id,
          documentType: supDoc.documentType,
          fileName: docRecord.fileName,
          sha256Checksum: docRecord.sha256Checksum,
          expiryDate: supDoc.expiryDate,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(
        {
          ...supDoc,
          fileName: docRecord.fileName,
          mimeType: docRecord.mimeType,
          fileSizeBytes: docRecord.fileSizeBytes,
          sha256Checksum: docRecord.sha256Checksum,
          storageKey: docRecord.storageKey,
          uploadedBy: docRecord.uploadedBy,
          documentRecord: docRecord,
        },
        { status: 201, requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
