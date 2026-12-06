import { z } from "zod";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { fail, getRequestId, ok } from "@/server/http/response";
import { runCopilotQuery } from "@/server/modules/copilot/copilot.service";

const copilotQuerySchema = z.object({
  query: z
    .string()
    .trim()
    .min(2, "Please enter a procurement question (at least 2 characters).")
    .max(1000, "Query must not exceed 1000 characters."),
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "copilot:query", async ({ user, tx }) => {
      const body = await parseJsonBody(req, copilotQuerySchema);
      const result = await runCopilotQuery(tx, user, body.query, {
        ipAddress: getClientIp(req),
        requestId,
      });

      return ok(result, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
