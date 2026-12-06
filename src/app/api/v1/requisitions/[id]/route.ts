import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import {
  getRequisitionById,
  updateRequisition,
  updateRequisitionSchema,
} from "@/server/modules/requisitions/requisition.service";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid requisition ID.", 400);
    }

    return await withAuthorizedTenant(req, "requisitions:read", async ({ user, tx }) => {
      const detail = await getRequisitionById(tx, user, parsedId.data);
      return ok(detail, { requestId });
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
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid requisition ID.", 400);
    }

    return await withAuthorizedTenant(req, "requisitions:edit", async ({ user, tx }) => {
      const body = await parseJsonBody(req, updateRequisitionSchema);
      const updated = await updateRequisition(tx, user, parsedId.data, body, {
        ipAddress: getClientIp(req),
        requestId,
      });
      return ok(updated, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
