import { withAuthorizedTenant } from "@/server/auth/guard";
import { fail, getRequestId, ok } from "@/server/http/response";
import { listApprovalInbox } from "@/server/modules/requisitions/requisition.service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "approvals:read", async ({ user, tx }) => {
      const items = await listApprovalInbox(tx, user);
      return ok(items, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
