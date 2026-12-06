import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { fail, getRequestId, ok } from "@/server/http/response";
import {
  createApprovalWorkflow,
  createApprovalWorkflowSchema,
  listApprovalWorkflows,
  updateApprovalWorkflow,
  updateApprovalWorkflowSchema,
} from "@/server/modules/requisitions/requisition.service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "approvals:read", async ({ user, tx }) => {
      const workflows = await listApprovalWorkflows(tx, user.tenantId);
      return ok(workflows, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "approvals:configure", async ({ user, tx }) => {
      const body = await parseJsonBody(req, createApprovalWorkflowSchema);
      const created = await createApprovalWorkflow(tx, user, body, {
        ipAddress: getClientIp(req),
        requestId,
      });
      return ok(created, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "approvals:configure", async ({ user, tx }) => {
      const body = await parseJsonBody(req, updateApprovalWorkflowSchema);
      const updated = await updateApprovalWorkflow(tx, user, body, {
        ipAddress: getClientIp(req),
        requestId,
      });
      return ok(updated, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
