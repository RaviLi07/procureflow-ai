import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { getGrnById } from "@/server/modules/grns/grn.service";

export async function GET(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid GRN ID.", 400);
    }

    return await withAuthorizedTenant(req, "grn:read", async ({ user, tx }) => {
      const detail = await getGrnById(tx, user, parsedId.data);
      return ok(detail, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
