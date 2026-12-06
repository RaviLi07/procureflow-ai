import crypto from "node:crypto";
import { and, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { paginationQuerySchema, uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES, INVOICE_STATUSES, PAYMENT_STATUSES } from "@/lib/contracts/enums";
import { calcLineTax, dec, money, qty } from "@/lib/decimal";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import {
  documentRecords,
  invoiceItems,
  invoiceMatches,
  invoices,
  poItems,
  products,
  purchaseOrders,
  suppliers,
} from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { extractInvoiceFromContent } from "@/server/modules/invoices/ocr.service";
import { generateNextDocNumber } from "@/server/modules/shared/doc-number";

const invoiceItemInputSchema = z.object({
  poItemId: z.string().uuid().optional().nullable(),
  productId: z.string().uuid().optional().nullable(),
  description: z.string().trim().min(1).max(300),
  quantity: z.coerce.number().positive(),
  unitPrice: z.coerce.number().nonnegative(),
  taxRate: z.coerce.number().min(0).max(100).default(18),
  taxAmount: z.coerce.number().min(0).optional(),
  lineTotal: z.coerce.number().min(0).optional(),
});

const documentMetaInputSchema = z.object({
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.string().trim().min(3).max(120).default("application/pdf"),
  fileSizeBytes: z.coerce.number().int().min(1).max(50 * 1024 * 1024).optional(),
  sha256Checksum: z.string().trim().min(16).max(128).optional(),
  contentBase64: z.string().optional(),
});

const createInvoiceSchema = z.object({
  purchaseOrderId: z.string().uuid(),
  supplierId: z.string().uuid().optional(),
  supplierInvoiceNumber: z.string().trim().min(1).max(100),
  invoiceDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "invoiceDate must be YYYY-MM-DD."),
  dueDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "dueDate must be YYYY-MM-DD.")
    .optional(),
  supplierGstin: z.string().trim().max(30).optional().nullable(),
  currency: z.string().trim().min(3).max(10).optional(),
  subtotalAmount: z.coerce.number().nonnegative().optional(),
  taxAmount: z.coerce.number().nonnegative().optional(),
  totalAmount: z.coerce.number().nonnegative().optional(),
  ocrExtractedData: z.record(z.unknown()).optional().nullable(),
  rawText: z.string().max(250_000).optional(),
  items: z.array(invoiceItemInputSchema).min(1),
  document: documentMetaInputSchema.optional(),
});

function isUniqueConstraintError(err: unknown, constraintName: string): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: string; constraint?: string; message?: string };
  if (e.code === "23505") {
    if (!e.constraint || e.constraint === constraintName) return true;
  }
  return typeof e.message === "string" && e.message.includes(constraintName);
}

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "invoices:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      const statusParam = url.searchParams.get("status")?.trim() || null;
      const paymentStatusParam = url.searchParams.get("paymentStatus")?.trim() || null;
      const purchaseOrderIdParam = url.searchParams.get("purchaseOrderId")?.trim() || null;
      const supplierIdParam = url.searchParams.get("supplierId")?.trim() || null;

      if (purchaseOrderIdParam && !uuidSchema.safeParse(purchaseOrderIdParam).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid purchaseOrderId.", 400);
      }
      if (supplierIdParam && !uuidSchema.safeParse(supplierIdParam).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid supplierId.", 400);
      }

      const conditions: SQL[] = [eq(invoices.tenantId, user.tenantId)];

      if (user.role === "SUPPLIER") {
        if (!user.supplierId) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
            "Supplier profile is not linked to this account.",
            403
          );
        }
        if (supplierIdParam && supplierIdParam !== user.supplierId) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN_RESOURCE_SCOPE,
            "Access restricted to your own supplier invoices.",
            403
          );
        }
        conditions.push(eq(invoices.supplierId, user.supplierId));
      } else if (supplierIdParam) {
        conditions.push(eq(invoices.supplierId, supplierIdParam));
      }

      if (purchaseOrderIdParam) {
        conditions.push(eq(invoices.purchaseOrderId, purchaseOrderIdParam));
      }

      if (statusParam) {
        const statuses = statusParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        for (const s of statuses) {
          if (!(INVOICE_STATUSES as readonly string[]).includes(s)) {
            throw new AppError(ERROR_CODES.VALIDATION_ERROR, `Invalid invoice status '${s}'.`, 400);
          }
        }
        if (statuses.length === 1) {
          conditions.push(eq(invoices.status, statuses[0]));
        } else if (statuses.length > 1) {
          conditions.push(inArray(invoices.status, statuses));
        }
      }

      if (paymentStatusParam) {
        const pStatuses = paymentStatusParam
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean);
        for (const s of pStatuses) {
          if (!(PAYMENT_STATUSES as readonly string[]).includes(s)) {
            throw new AppError(
              ERROR_CODES.VALIDATION_ERROR,
              `Invalid payment status '${s}'.`,
              400
            );
          }
        }
        if (pStatuses.length === 1) {
          conditions.push(eq(invoices.paymentStatus, pStatuses[0]));
        } else if (pStatuses.length > 1) {
          conditions.push(inArray(invoices.paymentStatus, pStatuses));
        }
      }

      if (search) {
        const searchCond = or(
          ilike(invoices.internalInvoiceNumber, `%${search}%`),
          ilike(invoices.supplierInvoiceNumber, `%${search}%`),
          ilike(suppliers.legalName, `%${search}%`),
          ilike(purchaseOrders.poNumber, `%${search}%`)
        );
        if (searchCond) conditions.push(searchCond);
      }

      const whereClause = and(...conditions);

      const [{ count: total }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(invoices)
        .innerJoin(suppliers, eq(invoices.supplierId, suppliers.id))
        .innerJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
        .where(whereClause);

      const rows = await tx
        .select({
          id: invoices.id,
          tenantId: invoices.tenantId,
          internalInvoiceNumber: invoices.internalInvoiceNumber,
          supplierInvoiceNumber: invoices.supplierInvoiceNumber,
          supplierId: invoices.supplierId,
          supplierCode: suppliers.supplierCode,
          supplierName: suppliers.legalName,
          purchaseOrderId: invoices.purchaseOrderId,
          poNumber: purchaseOrders.poNumber,
          invoiceDate: invoices.invoiceDate,
          dueDate: invoices.dueDate,
          supplierGstin: invoices.supplierGstin,
          currency: invoices.currency,
          subtotalAmount: invoices.subtotalAmount,
          taxAmount: invoices.taxAmount,
          totalAmount: invoices.totalAmount,
          status: invoices.status,
          paymentStatus: invoices.paymentStatus,
          erpHandoffRef: invoices.erpHandoffRef,
          uploadedBy: invoices.uploadedBy,
          approvedBy: invoices.approvedBy,
          approvedAt: invoices.approvedAt,
          documentRecordId: invoices.documentRecordId,
          createdAt: invoices.createdAt,
          updatedAt: invoices.updatedAt,
        })
        .from(invoices)
        .innerJoin(suppliers, eq(invoices.supplierId, suppliers.id))
        .innerJoin(purchaseOrders, eq(invoices.purchaseOrderId, purchaseOrders.id))
        .where(whereClause)
        .orderBy(desc(invoices.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      // Attach latest 3-way match summary per invoice
      const invoiceIds = rows.map((r) => r.id);
      const matchRows =
        invoiceIds.length > 0
          ? await tx
              .select({
                invoiceId: invoiceMatches.invoiceId,
                matchStatus: invoiceMatches.matchStatus,
                quantityVariance: invoiceMatches.quantityVariance,
                priceVariance: invoiceMatches.priceVariance,
                taxVariance: invoiceMatches.taxVariance,
                discrepancies: invoiceMatches.discrepancies,
                createdAt: invoiceMatches.createdAt,
              })
              .from(invoiceMatches)
              .where(
                and(
                  eq(invoiceMatches.tenantId, user.tenantId),
                  inArray(invoiceMatches.invoiceId, invoiceIds)
                )
              )
              .orderBy(desc(invoiceMatches.createdAt))
          : [];

      const latestMatchMap = new Map<string, (typeof matchRows)[number]>();
      for (const m of matchRows) {
        if (!latestMatchMap.has(m.invoiceId)) {
          latestMatchMap.set(m.invoiceId, m);
        }
      }

      const enriched = rows.map((row) => {
        const latestMatch = latestMatchMap.get(row.id) ?? null;
        return {
          ...row,
          latestMatchStatus: latestMatch?.matchStatus ?? null,
          discrepancyCount: latestMatch ? latestMatch.discrepancies.length : 0,
        };
      });

      return ok(enriched, {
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
    const contentType = req.headers.get("content-type") ?? "";
    let body: z.infer<typeof createInvoiceSchema>;
    let uploadedFileBuffer: Buffer | null = null;
    let uploadedFileMeta: { fileName: string; mimeType: string; sizeBytes: number } | null = null;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const payloadEntry = formData.get("payload");
      const fileEntry = formData.get("file");

      if (typeof payloadEntry !== "string" || !payloadEntry.trim()) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          "Multipart invoice upload must include a JSON 'payload' field.",
          400
        );
      }

      let parsedRaw: unknown;
      try {
        parsedRaw = JSON.parse(payloadEntry);
      } catch {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON in 'payload' field.", 400);
      }
      body = createInvoiceSchema.parse(parsedRaw);

      if (fileEntry instanceof File) {
        uploadedFileBuffer = Buffer.from(await fileEntry.arrayBuffer());
        uploadedFileMeta = {
          fileName: fileEntry.name || "invoice-document.pdf",
          mimeType: fileEntry.type || "application/octet-stream",
          sizeBytes: Math.max(1, uploadedFileBuffer.byteLength),
        };
      }
    } else {
      let raw: unknown;
      try {
        raw = await req.json();
      } catch {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid or empty JSON request body.", 400);
      }
      body = createInvoiceSchema.parse(raw);
    }

    return await withAuthorizedTenant(req, "invoices:manage", async ({ user, tx }) => {
      const [po] = await tx
        .select()
        .from(purchaseOrders)
        .where(
          and(
            eq(purchaseOrders.id, body.purchaseOrderId),
            eq(purchaseOrders.tenantId, user.tenantId)
          )
        );

      if (!po) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase Order not found.", 404);
      }

      if (
        po.status === "DRAFT" ||
        po.status === "PENDING_APPROVAL" ||
        po.status === "CANCELLED"
      ) {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Cannot upload an invoice against Purchase Order '${po.poNumber}' in status '${po.status}'.`,
          400
        );
      }

      if (body.supplierId && body.supplierId !== po.supplierId) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          "Invoice supplierId does not match the Purchase Order supplier.",
          400
        );
      }

      const [supplier] = await tx
        .select()
        .from(suppliers)
        .where(and(eq(suppliers.id, po.supplierId), eq(suppliers.tenantId, user.tenantId)));

      if (!supplier) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Linked supplier not found.", 404);
      }

      // Enforce duplicate (tenantId, supplierId, supplierInvoiceNumber) -> 409 DUPLICATE_DOCUMENT
      const normalizedSupplierInvNo = body.supplierInvoiceNumber.trim();
      const [existingDuplicate] = await tx
        .select({ id: invoices.id, internalInvoiceNumber: invoices.internalInvoiceNumber })
        .from(invoices)
        .where(
          and(
            eq(invoices.tenantId, user.tenantId),
            eq(invoices.supplierId, po.supplierId),
            eq(invoices.supplierInvoiceNumber, normalizedSupplierInvNo)
          )
        );

      if (existingDuplicate) {
        throw new AppError(
          ERROR_CODES.DUPLICATE_DOCUMENT,
          `Duplicate invoice detected: supplier invoice '${normalizedSupplierInvNo}' already exists as '${existingDuplicate.internalInvoiceNumber}'.`,
          409,
          { existingInvoiceId: existingDuplicate.id }
        );
      }

      // Validate PO items & products referenced by invoice items
      const poItemRows = await tx
        .select()
        .from(poItems)
        .where(and(eq(poItems.purchaseOrderId, po.id), eq(poItems.tenantId, user.tenantId)));

      const poItemMap = new Map(poItemRows.map((p) => [p.id, p]));
      const poItemByProductMap = new Map<string, (typeof poItemRows)[number]>();
      for (const p of poItemRows) {
        if (!poItemByProductMap.has(p.productId)) {
          poItemByProductMap.set(p.productId, p);
        }
      }

      const requestedProductIds = Array.from(
        new Set(body.items.map((i) => i.productId).filter((v): v is string => Boolean(v)))
      );
      const validProductIds = new Set<string>();
      if (requestedProductIds.length > 0) {
        const prodRows = await tx
          .select({ id: products.id })
          .from(products)
          .where(and(eq(products.tenantId, user.tenantId), inArray(products.id, requestedProductIds)));
        for (const p of prodRows) validProductIds.add(p.id);
        for (const pid of requestedProductIds) {
          if (!validProductIds.has(pid)) {
            throw new AppError(
              ERROR_CODES.NOT_FOUND,
              `Product '${pid}' not found in this organization.`,
              404
            );
          }
        }
      }

      let computedSubtotalDec = dec(0);
      let computedTaxDec = dec(0);
      let computedTotalDec = dec(0);

      const preparedItems = body.items.map((item) => {
        let resolvedPoItemId = item.poItemId ?? null;
        let resolvedProductId = item.productId ?? null;

        if (resolvedPoItemId) {
          const poLine = poItemMap.get(resolvedPoItemId);
          if (!poLine) {
            throw new AppError(
              ERROR_CODES.VALIDATION_ERROR,
              `poItemId '${resolvedPoItemId}' does not belong to Purchase Order '${po.poNumber}'.`,
              400
            );
          }
          resolvedProductId = resolvedProductId ?? poLine.productId;
        } else if (resolvedProductId) {
          const matchingPoLine = poItemByProductMap.get(resolvedProductId);
          if (matchingPoLine) {
            resolvedPoItemId = matchingPoLine.id;
          }
        }

        const calc = calcLineTax(item.quantity, item.unitPrice, item.taxRate);
        const taxAmountStr =
          item.taxAmount !== undefined ? money(item.taxAmount) : calc.taxAmount;
        const lineTotalStr =
          item.lineTotal !== undefined
            ? money(item.lineTotal)
            : dec(calc.subtotal).plus(dec(taxAmountStr)).toFixed(4);

        computedSubtotalDec = computedSubtotalDec.plus(dec(calc.subtotal));
        computedTaxDec = computedTaxDec.plus(dec(taxAmountStr));
        computedTotalDec = computedTotalDec.plus(dec(lineTotalStr));

        return {
          poItemId: resolvedPoItemId,
          productId: resolvedProductId,
          description: item.description,
          quantity: qty(item.quantity),
          unitPrice: money(item.unitPrice),
          taxRate: money(item.taxRate),
          taxAmount: taxAmountStr,
          lineTotal: lineTotalStr,
        };
      });

      const subtotalAmount =
        body.subtotalAmount !== undefined
          ? money(body.subtotalAmount)
          : computedSubtotalDec.toFixed(4);
      const taxAmount =
        body.taxAmount !== undefined ? money(body.taxAmount) : computedTaxDec.toFixed(4);
      const totalAmount =
        body.totalAmount !== undefined ? money(body.totalAmount) : computedTotalDec.toFixed(4);

      const dueDate =
        body.dueDate ??
        new Date(
          new Date(`${body.invoiceDate}T00:00:00Z`).getTime() +
            Math.max(0, supplier.paymentTermsDays) * 86_400_000
        )
          .toISOString()
          .slice(0, 10);

      let ocrExtractedData: Record<string, unknown> | null = body.ocrExtractedData ?? null;
      if (!ocrExtractedData && body.rawText && body.rawText.trim().length > 0) {
        const extracted = extractInvoiceFromContent(body.rawText, body.document?.fileName);
        ocrExtractedData = extracted as unknown as Record<string, unknown>;
      } else if (!ocrExtractedData && uploadedFileBuffer) {
        const extracted = extractInvoiceFromContent(
          uploadedFileBuffer,
          uploadedFileMeta?.fileName
        );
        ocrExtractedData = extracted as unknown as Record<string, unknown>;
      }

      const internalInvoiceNumber = await generateNextDocNumber(
        tx,
        user.tenantId,
        "INV",
        "invoices",
        "internal_invoice_number"
      );

      let createdInvoice: typeof invoices.$inferSelect;
      try {
        const [inserted] = await tx
          .insert(invoices)
          .values({
            tenantId: user.tenantId,
            internalInvoiceNumber,
            supplierInvoiceNumber: normalizedSupplierInvNo,
            supplierId: po.supplierId,
            purchaseOrderId: po.id,
            invoiceDate: body.invoiceDate,
            dueDate,
            supplierGstin: body.supplierGstin?.trim().toUpperCase() || null,
            currency: (body.currency ?? po.currency).toUpperCase(),
            subtotalAmount,
            taxAmount,
            totalAmount,
            ocrExtractedData,
            status: ocrExtractedData ? "EXTRACTED" : "UPLOADED",
            paymentStatus: "UNPAID",
            uploadedBy: user.userId,
          })
          .returning();
        createdInvoice = inserted;
      } catch (err) {
        if (isUniqueConstraintError(err, "invoices_tenant_supplier_inv_uq")) {
          throw new AppError(
            ERROR_CODES.DUPLICATE_DOCUMENT,
            `Duplicate invoice detected: supplier invoice '${normalizedSupplierInvNo}' already exists for this supplier.`,
            409
          );
        }
        throw err;
      }

      let documentRecord: typeof documentRecords.$inferSelect | null = null;
      if (uploadedFileBuffer && uploadedFileMeta) {
        const sha256Checksum = crypto
          .createHash("sha256")
          .update(uploadedFileBuffer)
          .digest("hex");
        const safeName = uploadedFileMeta.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
        const storageKey = `tenants/${user.tenantId}/invoices/${createdInvoice.id}/${crypto.randomUUID()}-${safeName}`;

        const [docRow] = await tx
          .insert(documentRecords)
          .values({
            tenantId: user.tenantId,
            entityType: "INVOICE",
            entityId: createdInvoice.id,
            fileName: uploadedFileMeta.fileName,
            mimeType: uploadedFileMeta.mimeType,
            fileSizeBytes: uploadedFileMeta.sizeBytes,
            sha256Checksum,
            storageKey,
            uploadedBy: user.userId,
          })
          .returning();

        documentRecord = docRow;
        const [withDoc] = await tx
          .update(invoices)
          .set({ documentRecordId: docRow.id, updatedAt: new Date() })
          .where(and(eq(invoices.id, createdInvoice.id), eq(invoices.tenantId, user.tenantId)))
          .returning();
        createdInvoice = withDoc;
      } else if (body.document) {
        let sha256Checksum = body.document.sha256Checksum;
        let fileSizeBytes = body.document.fileSizeBytes ?? 1024;
        if (body.document.contentBase64) {
          const buf = Buffer.from(body.document.contentBase64, "base64");
          sha256Checksum = crypto.createHash("sha256").update(buf).digest("hex");
          fileSizeBytes = Math.max(1, buf.byteLength);
        }
        if (!sha256Checksum) {
          sha256Checksum = crypto
            .createHash("sha256")
            .update(
              `${user.tenantId}:${createdInvoice.id}:${body.document.fileName}:${Date.now()}`
            )
            .digest("hex");
        }
        const safeName = body.document.fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
        const storageKey = `tenants/${user.tenantId}/invoices/${createdInvoice.id}/${crypto.randomUUID()}-${safeName}`;

        const [docRow] = await tx
          .insert(documentRecords)
          .values({
            tenantId: user.tenantId,
            entityType: "INVOICE",
            entityId: createdInvoice.id,
            fileName: body.document.fileName,
            mimeType: body.document.mimeType,
            fileSizeBytes,
            sha256Checksum,
            storageKey,
            uploadedBy: user.userId,
          })
          .returning();

        documentRecord = docRow;
        const [withDoc] = await tx
          .update(invoices)
          .set({ documentRecordId: docRow.id, updatedAt: new Date() })
          .where(and(eq(invoices.id, createdInvoice.id), eq(invoices.tenantId, user.tenantId)))
          .returning();
        createdInvoice = withDoc;
      }

      const insertedItems = await tx
        .insert(invoiceItems)
        .values(
          preparedItems.map((item) => ({
            tenantId: user.tenantId,
            invoiceId: createdInvoice.id,
            poItemId: item.poItemId,
            productId: item.productId,
            description: item.description,
            quantity: item.quantity,
            unitPrice: item.unitPrice,
            taxRate: item.taxRate,
            taxAmount: item.taxAmount,
            lineTotal: item.lineTotal,
          }))
        )
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "INVOICE_UPLOADED",
        entityType: "INVOICE",
        entityId: createdInvoice.id,
        afterState: {
          internalInvoiceNumber: createdInvoice.internalInvoiceNumber,
          supplierInvoiceNumber: createdInvoice.supplierInvoiceNumber,
          purchaseOrderId: createdInvoice.purchaseOrderId,
          supplierId: createdInvoice.supplierId,
          totalAmount: createdInvoice.totalAmount,
          status: createdInvoice.status,
          itemCount: insertedItems.length,
          documentRecordId: createdInvoice.documentRecordId,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(
        {
          invoice: createdInvoice,
          items: insertedItems,
          documentRecord,
        },
        { status: 201, requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
