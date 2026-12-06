import { withAuthorizedTenant } from "@/server/auth/guard";
import { fail, getRequestId, ok } from "@/server/http/response";
import {
  getProcurementAnalytics,
  parseAnalyticsFiltersFromUrl,
} from "@/server/modules/analytics/analytics.service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const filters = parseAnalyticsFiltersFromUrl(req.url);
    return await withAuthorizedTenant(req, "analytics:read", async ({ user, tx }) => {
      const analytics = await getProcurementAnalytics(tx, user, filters);
      return ok(analytics, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
