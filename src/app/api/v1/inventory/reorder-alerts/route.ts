import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { getReorderAlerts } from "@/server/modules/inventory/inventory.service";

const VALID_SEVERITIES = new Set(["OUT_OF_STOCK", "BELOW_REORDER", "AT_REORDER"]);

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "inventory:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const search = url.searchParams.get("search")?.trim() || null;
      const severityParam = url.searchParams.get("severity")?.trim() || null;

      if (severityParam && !VALID_SEVERITIES.has(severityParam)) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          `Invalid severity '${severityParam}'.`,
          400
        );
      }

      const alerts = await getReorderAlerts(tx, user.tenantId, {
        search,
        severity: severityParam as "OUT_OF_STOCK" | "BELOW_REORDER" | "AT_REORDER" | null,
      });

      return ok(alerts, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
