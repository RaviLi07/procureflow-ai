import { and, eq } from "drizzle-orm";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { assertDepartmentScope, withAuthorizedTenant } from "@/server/auth/guard";
import { requisitions, rfqs } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { compareRfqQuotations } from "@/server/modules/comparison/comparison.service";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid RFQ ID.", 400);
    }

    return await withAuthorizedTenant(
      req,
      ["quotations:compare", "quotations:read"],
      async ({ user, tx }) => {
        if (user.role === "SUPPLIER") {
          throw new AppError(
            ERROR_CODES.FORBIDDEN,
            "Suppliers are not permitted to view competitor quotation comparisons.",
            403
          );
        }

        const [rfqRow] = await tx
          .select({
            id: rfqs.id,
            departmentId: requisitions.departmentId,
          })
          .from(rfqs)
          .innerJoin(requisitions, eq(rfqs.requisitionId, requisitions.id))
          .where(and(eq(rfqs.id, parsedId.data), eq(rfqs.tenantId, user.tenantId)));

        if (!rfqRow) {
          throw new AppError(ERROR_CODES.NOT_FOUND, "RFQ not found in this organization.", 404);
        }

        assertDepartmentScope(user, rfqRow.departmentId);

        const comparison = await compareRfqQuotations(tx, user.tenantId, parsedId.data);
        return ok(comparison, { requestId });
      }
    );
  } catch (err) {
    return fail(err, requestId);
  }
}
