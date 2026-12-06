import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { resubmitRequisition } from "@/server/modules/requisitions/requisition.service";

export async function POST(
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

    return await withAuthorizedTenant(req, "requisitions:submit", async ({ user, tx }) => {
      const resubmitted = await resubmitRequisition(tx, user, parsedId.data, {
        ipAddress: getClientIp(req),
        requestId,
      });
      return ok(resubmitted, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
