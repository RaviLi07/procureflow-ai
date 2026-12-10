import { and, desc, eq, ilike, inArray, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { paginationQuerySchema } from "@/lib/contracts/api";
import { ERROR_CODES, RFQ_STATUSES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import {
  quotations,
  requisitions,
  rfqs,
  rfqSuppliers,
  suppliers,
} from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { generateNextDocNumber } from "@/server/modules/shared/doc-number";

const createRfqSchema = z.object({
  requisitionId: z.string().uuid(),
  title: z.string().trim().min(3).max(200).optional(),
  notes: z.string().trim().max(2000).optional().nullable(),
  submissionDeadline: z.string().trim().min(8).max(64),
  supplierIds: z.array(z.string().uuid()).min(1, "Select at least one verified supplier."),
});

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "rfqs:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      const statusFilter = url.searchParams.get("status")?.trim() || null;
      if (statusFilter && !(RFQ_STATUSES as readonly string[]).includes(statusFilter)) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid RFQ status filter.", 400);
      }

      if (user.role === "SUPPLIER") {
        if (!user.supplierId) {
          return ok([], {
            requestId,
            pagination: { page, pageSize, total: 0 },
          });
        }

        const conditions: SQL[] = [
          eq(rfqs.tenantId, user.tenantId),
          eq(rfqSuppliers.tenantId, user.tenantId),
          eq(rfqSuppliers.supplierId, user.supplierId),
        ];
        if (statusFilter) {
          conditions.push(eq(rfqs.status, statusFilter));
        }
        if (search) {
          const cond = or(
            ilike(rfqs.rfqNumber, `%${search}%`),
            ilike(rfqs.title, `%${search}%`),
            ilike(requisitions.prNumber, `%${search}%`)
          );
          if (cond) conditions.push(cond);
        }

        const whereClause = and(...conditions);

        const [{ count: total }] = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(rfqs)
          .innerJoin(rfqSuppliers, eq(rfqs.id, rfqSuppliers.rfqId))
          .innerJoin(requisitions, eq(rfqs.requisitionId, requisitions.id))
          .where(whereClause);

        const rows = await tx
          .select({
            id: rfqs.id,
            tenantId: rfqs.tenantId,
            rfqNumber: rfqs.rfqNumber,
            requisitionId: rfqs.requisitionId,
            prNumber: requisitions.prNumber,
            requisitionTitle: requisitions.title,
            currency: requisitions.currency,
            requiredDeliveryDate: requisitions.requiredDeliveryDate,
            title: rfqs.title,
            notes: rfqs.notes,
            submissionDeadline: rfqs.submissionDeadline,
            status: rfqs.status,
            createdBy: rfqs.createdBy,
            awardedQuotationId: rfqs.awardedQuotationId,
            createdAt: rfqs.createdAt,
            updatedAt: rfqs.updatedAt,
            myResponseStatus: rfqSuppliers.responseStatus,
            invitedAt: rfqSuppliers.invitedAt,
          })
          .from(rfqs)
          .innerJoin(rfqSuppliers, eq(rfqs.id, rfqSuppliers.rfqId))
          .innerJoin(requisitions, eq(rfqs.requisitionId, requisitions.id))
          .where(whereClause)
          .orderBy(desc(rfqs.createdAt))
          .limit(pageSize)
          .offset((page - 1) * pageSize);

        const rfqIds = rows.map((r) => r.id);
        const myQuotes =
          rfqIds.length > 0
            ? await tx
                .select({
                  id: quotations.id,
                  rfqId: quotations.rfqId,
                  quoteNumber: quotations.quoteNumber,
                  totalLandedCost: quotations.totalLandedCost,
                  status: quotations.status,
                  submittedAt: quotations.submittedAt,
                })
                .from(quotations)
                .where(
                  and(
                    eq(quotations.tenantId, user.tenantId),
                    eq(quotations.supplierId, user.supplierId),
                    inArray(quotations.rfqId, rfqIds)
                  )
                )
            : [];

        const quoteByRfq = new Map(myQuotes.map((q) => [q.rfqId, q]));
        const enriched = rows.map((row) => {
          const myQuotation = quoteByRfq.get(row.id) ?? null;
          const awardedToMe = Boolean(
            row.awardedQuotationId && myQuotation && row.awardedQuotationId === myQuotation.id
          );
          return {
            ...row,
            createdBy: undefined,
            awardedQuotationId: awardedToMe ? row.awardedQuotationId : null,
            awardOutcome:
              row.status === "AWARDED"
                ? awardedToMe
                  ? "AWARDED_TO_YOU"
                  : "AWARDED_TO_ANOTHER_VENDOR"
                : null,
            myQuotation,
          };
        });

        return ok(enriched, {
          requestId,
          pagination: { page, pageSize, total },
        });
      }

      const conditions: SQL[] = [eq(rfqs.tenantId, user.tenantId)];
      if (statusFilter) {
        conditions.push(eq(rfqs.status, statusFilter));
      }
      if (search) {
        const cond = or(
          ilike(rfqs.rfqNumber, `%${search}%`),
          ilike(rfqs.title, `%${search}%`),
          ilike(requisitions.prNumber, `%${search}%`)
        );
        if (cond) conditions.push(cond);
      }

      const whereClause = and(...conditions);

      const [{ count: total }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(rfqs)
        .innerJoin(requisitions, eq(rfqs.requisitionId, requisitions.id))
        .where(whereClause);

      const rows = await tx
        .select({
          id: rfqs.id,
          tenantId: rfqs.tenantId,
          rfqNumber: rfqs.rfqNumber,
          requisitionId: rfqs.requisitionId,
          prNumber: requisitions.prNumber,
          requisitionTitle: requisitions.title,
          currency: requisitions.currency,
          estimatedTotal: requisitions.estimatedTotal,
          requiredDeliveryDate: requisitions.requiredDeliveryDate,
          title: rfqs.title,
          notes: rfqs.notes,
          submissionDeadline: rfqs.submissionDeadline,
          status: rfqs.status,
          createdBy: rfqs.createdBy,
          awardedQuotationId: rfqs.awardedQuotationId,
          createdAt: rfqs.createdAt,
          updatedAt: rfqs.updatedAt,
        })
        .from(rfqs)
        .innerJoin(requisitions, eq(rfqs.requisitionId, requisitions.id))
        .where(whereClause)
        .orderBy(desc(rfqs.createdAt))
        .limit(pageSize)
        .offset((page - 1) * pageSize);

      const rfqIds = rows.map((r) => r.id);
      const [inviteRows, quotationRows] =
        rfqIds.length > 0
          ? await Promise.all([
              tx
                .select({
                  rfqId: rfqSuppliers.rfqId,
                  supplierId: rfqSuppliers.supplierId,
                  responseStatus: rfqSuppliers.responseStatus,
                  supplierName: suppliers.legalName,
                  supplierCode: suppliers.supplierCode,
                })
                .from(rfqSuppliers)
                .innerJoin(suppliers, eq(rfqSuppliers.supplierId, suppliers.id))
                .where(
                  and(
                    eq(rfqSuppliers.tenantId, user.tenantId),
                    inArray(rfqSuppliers.rfqId, rfqIds)
                  )
                ),
              tx
                .select({
                  rfqId: quotations.rfqId,
                  supplierId: quotations.supplierId,
                })
                .from(quotations)
                .where(
                  and(
                    eq(quotations.tenantId, user.tenantId),
                    inArray(quotations.rfqId, rfqIds)
                  )
                ),
            ])
          : [[], []];

      const inviteMap = new Map<string, typeof inviteRows>();
      for (const inv of inviteRows) {
        const list = inviteMap.get(inv.rfqId) ?? [];
        list.push(inv);
        inviteMap.set(inv.rfqId, list);
      }

      const quotedSupplierSetMap = new Map<string, Set<string>>();
      for (const q of quotationRows) {
        const set = quotedSupplierSetMap.get(q.rfqId) ?? new Set<string>();
        set.add(q.supplierId);
        quotedSupplierSetMap.set(q.rfqId, set);
      }

      const enriched = rows.map((row) => {
        const invites = inviteMap.get(row.id) ?? [];
        const quoteSet = quotedSupplierSetMap.get(row.id) ?? new Set<string>();
        const quotedByInviteStatus = invites.filter((i) =>
          ["QUOTED", "SUBMITTED", "AWARDED", "REJECTED"].includes(i.responseStatus)
        ).length;
        return {
          ...row,
          invitedSupplierCount: invites.length,
          quotedCount: Math.max(quoteSet.size, quotedByInviteStatus),
          invitedSuppliers: invites,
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
    const body = await parseJsonBody(req, createRfqSchema);
    const parsedDeadline = new Date(body.submissionDeadline);
    if (Number.isNaN(parsedDeadline.getTime())) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Invalid submissionDeadline date/time.",
        400
      );
    }

    const uniqueSupplierIds = Array.from(new Set(body.supplierIds));

    return await withAuthorizedTenant(req, "rfqs:manage", async ({ user, tx }) => {
      const [reqRow] = await tx
        .select()
        .from(requisitions)
        .where(
          and(
            eq(requisitions.id, body.requisitionId),
            eq(requisitions.tenantId, user.tenantId)
          )
        );

      if (!reqRow) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Requisition not found.", 404);
      }

      if (reqRow.status !== "APPROVED") {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `RFQ can only be generated from an APPROVED requisition (current status: ${reqRow.status}).`,
          400
        );
      }

      const selectedSuppliers = await tx
        .select()
        .from(suppliers)
        .where(
          and(
            eq(suppliers.tenantId, user.tenantId),
            inArray(suppliers.id, uniqueSupplierIds)
          )
        );

      if (selectedSuppliers.length !== uniqueSupplierIds.length) {
        throw new AppError(
          ERROR_CODES.NOT_FOUND,
          "One or more selected suppliers were not found in this organization.",
          404
        );
      }

      const unverified = selectedSuppliers.filter(
        (s) => s.verificationStatus !== "VERIFIED"
      );
      if (unverified.length > 0) {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          "Only VERIFIED suppliers can be invited to an RFQ.",
          400,
          {
            unverifiedSuppliers: unverified.map((s) => ({
              id: s.id,
              supplierCode: s.supplierCode,
              verificationStatus: s.verificationStatus,
            })),
          }
        );
      }

      const rfqNumber = await generateNextDocNumber(
        tx,
        user.tenantId,
        "RFQ",
        "rfqs",
        "rfq_number"
      );

      const resolvedTitle =
        body.title && body.title.trim().length >= 3
          ? body.title.trim()
          : `RFQ for ${reqRow.prNumber}: ${reqRow.title}`;

      const [createdRfq] = await tx
        .insert(rfqs)
        .values({
          tenantId: user.tenantId,
          rfqNumber,
          requisitionId: reqRow.id,
          title: resolvedTitle,
          notes: body.notes ?? null,
          submissionDeadline: parsedDeadline,
          status: "DRAFT",
          createdBy: user.userId,
        })
        .returning();

      const invitedRows = await tx
        .insert(rfqSuppliers)
        .values(
          uniqueSupplierIds.map((supplierId) => ({
            tenantId: user.tenantId,
            rfqId: createdRfq.id,
            supplierId,
            responseStatus: "INVITED",
          }))
        )
        .returning();

      await tx
        .update(requisitions)
        .set({
          status: "RFQ_CREATED",
          updatedAt: new Date(),
        })
        .where(
          and(eq(requisitions.id, reqRow.id), eq(requisitions.tenantId, user.tenantId))
        );

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "RFQ_CREATED",
        entityType: "RFQ",
        entityId: createdRfq.id,
        afterState: {
          rfqNumber: createdRfq.rfqNumber,
          requisitionId: reqRow.id,
          prNumber: reqRow.prNumber,
          supplierIds: uniqueSupplierIds,
          status: createdRfq.status,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "REQUISITION_STATUS_UPDATED",
        entityType: "REQUISITION",
        entityId: reqRow.id,
        beforeState: { status: reqRow.status },
        afterState: { status: "RFQ_CREATED", rfqId: createdRfq.id },
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(
        {
          ...createdRfq,
          prNumber: reqRow.prNumber,
          invitedSuppliers: invitedRows.map((inv) => {
            const sup = selectedSuppliers.find((s) => s.id === inv.supplierId);
            return {
              ...inv,
              supplierCode: sup?.supplierCode ?? null,
              legalName: sup?.legalName ?? null,
              email: sup?.email ?? null,
            };
          }),
        },
        { status: 201, requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
