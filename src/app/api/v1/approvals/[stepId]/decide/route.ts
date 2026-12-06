import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import {
  approvalDecisionSchema,
  decideApprovalStep,
} from "@/server/modules/requisitions/requisition.service";

export async function POST(
  req: Request,
  context: { params: Promise<{ stepId: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { stepId } = await context.params;
    const parsedStepId = uuidSchema.safeParse(stepId);
    if (!parsedStepId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid approval step ID.", 400);
    }

    return await withAuthorizedTenant(req, "approvals:decide", async ({ user, tx }) => {
      const body = await parseJsonBody(req, approvalDecisionSchema);
      const result = await decideApprovalStep(tx, user, parsedStepId.data, body, {
        ipAddress: getClientIp(req),
        requestId,
      });
      return ok(result, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
