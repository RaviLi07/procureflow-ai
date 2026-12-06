import { ROLE_PERMISSION_MATRIX } from "@/lib/contracts/rbac";
import { requireAuth } from "@/server/auth/guard";
import { fail, getRequestId, ok } from "@/server/http/response";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const user = await requireAuth(req);
    return ok(
      {
        user,
        permissions: ROLE_PERMISSION_MATRIX[user.role],
      },
      { requestId }
    );
  } catch (err) {
    return fail(err, requestId);
  }
}
