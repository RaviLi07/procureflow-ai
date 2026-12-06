import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { postGrn } from "@/server/modules/grns/grn.service";

export async function POST(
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

    return await withAuthorizedTenant(req, "grn:post", async ({ user, tx }) => {
      const posted = await postGrn(tx, {
        tenantId: user.tenantId,
        grnId: parsedId.data,
        actorUserId: user.userId,
        actorRole: user.role,
        requestId,
        ipAddress: getClientIp(req),
      });

      return ok(posted, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
