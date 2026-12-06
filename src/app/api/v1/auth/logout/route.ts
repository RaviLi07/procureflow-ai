import { clearSessionCookie, extractTokenFromRequest, verifySessionToken } from "@/server/auth/session";
import { getClientIp } from "@/server/auth/rate-limit";
import { withSystemDb } from "@/server/db/client";
import { fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const { token } = extractTokenFromRequest(req);
    if (token) {
      try {
        const payload = await verifySessionToken(token);
        await withSystemDb(async (tx) => {
          await recordAudit(tx, {
            tenantId: payload.tenantId,
            actorUserId: payload.userId,
            actorRole: payload.role,
            action: "AUTH_LOGOUT",
            entityType: "user",
            entityId: payload.userId,
            ipAddress: getClientIp(req),
            requestId,
          });
        });
      } catch {
        // Always allow logout even if token is expired or invalid
      }
    }

    const res = ok({ loggedOut: true }, { requestId });
    return clearSessionCookie(res);
  } catch (err) {
    return fail(err, requestId);
  }
}
