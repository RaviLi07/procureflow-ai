import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { paginationQuerySchema, uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES, QUOTATION_STATUSES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { quotations, requisitions, rfqs, suppliers } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "quotations:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      const rfqIdParam = url.searchParams.get("rfqId")?.trim() || null;
      const supplierIdParam = url.searchParams.get("supplierId")?.trim() || null;
      const statusParam = url.searchParams.get("status")?.trim() || null;

      if (rfqIdParam && !uuidSchema.safeParse(rfqIdParam).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid rfqId.", 400);
      }
      if (supplierIdParam && !uuidSchema.safeParse(supplierIdParam).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid supplierId.", 400);
      }
      if (
        statusParam &&
        !(QUOTATION_STATUSES as readonly string[]).includes(statusParam)
      ) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid quotation status.", 400);
      }

      const conditions: SQL[] = [eq(quotations.tenantId, user.tenantId)];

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
            "Access restricted to your own supplier quotations.",
            403
          );
        }
        conditions.push(eq(quotations.supplierId, user.supplierId));
      } else if (supplierIdParam) {
        conditions.push(eq(quotations.supplierId, supplierIdParam));
      }

      if (user.role === "DEPARTMENT_MANAGER" && user.departmentId) {
        conditions.push(eq(requisitions.departmentId, user.departmentId));
      }

      if (rfqIdParam) {
        conditions.push(eq(quotations.rfqId, rfqIdParam));
      }
      if (statusParam) {
        conditions.push(eq(quotations.status, statusParam));
      }

      if (search) {
        const searchCond = or(
          ilike(quotations.quoteNumber, `%${search}%`),
          ilike(rfqs.rfqNumber, `%${search}%`),
          ilike(rfqs.title, `%${search}%`),
          ilike(suppliers.legalName, `%${search}%`)
        );
        if (searchCond) conditions.push(searchCond);
      }

      const whereClause = and(...conditions);

      const [{ count: total }] = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(quotations)
        .innerJoin(rfqs, eq(quotations.rfqId, rfqs.id))
        .innerJoin(requisitions, eq(rfqs.requisitionId, requisitions.id))
        .innerJoin(suppliers, eq(quotations.supplierId, suppliers.id))
        .where(whereClause);

      const rows = await tx
        .select({
          id: quotations.id,
          tenantId: quotations.tenantId,
          quoteNumber: quotations.quoteNumber,
          rfqId: quotations.rfqId,
          rfqNumber: rfqs.rfqNumber,
          rfqTitle: rfqs.title,
          rfqStatus: rfqs.status,
          requisitionId: rfqs.requisitionId,
          prNumber: requisitions.prNumber,
          supplierId: quotations.supplierId,
          supplierCode: suppliers.supplierCode,
          supplierName: suppliers.legalName,
          supplierPerformanceScore: suppliers.performanceScore,
          currency: quotations.currency,
          subtotalAmount: quotations.subtotalAmount,
          taxAmount: quotations.taxAmount,
          freightAmount: quotations.freightAmount,
          additionalCharges: quotations.additionalCharges,
          totalLandedCost: quotations.totalLandedCost,
          deliveryLeadDays: quotations.deliveryLeadDays,
          paymentTerms: quotations.paymentTerms,
          warrantyMonths: quotations.warrantyMonths,
          validUntil: quotations.validUntil,
          status: quotations.status,
          comparisonScore: quotations.comparisonScore,
          notes: quotations.notes,
          submittedAt: quotations.submittedAt,
          createdAt: quotations.createdAt,
        })
        .from(quotations)
        .innerJoin(rfqs, eq(quotations.rfqId, rfqs.id))
        .innerJoin(requisitions, eq(rfqs.requisitionId, requisitions.id))
        .innerJoin(suppliers, eq(quotations.supplierId, suppliers.id))
        .where(whereClause)
        .orderBy(desc(quotations.submittedAt))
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
