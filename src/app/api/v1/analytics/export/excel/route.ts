import { NextResponse } from "next/server";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { fail, getRequestId } from "@/server/http/response";
import {
  getProcurementAnalytics,
  parseAnalyticsFiltersFromUrl,
} from "@/server/modules/analytics/analytics.service";
import { generateAnalyticsExcel } from "@/server/modules/analytics/export.service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const filters = parseAnalyticsFiltersFromUrl(req.url);
    const { buffer, filename } = await withAuthorizedTenant(
      req,
      "analytics:export",
      async ({ user, tx }) => {
        const analytics = await getProcurementAnalytics(tx, user, filters);
        const xlsxBuffer = await generateAnalyticsExcel(analytics, user.tenantName);
        const dateStamp = new Date().toISOString().slice(0, 10);
        const safeSlug = user.tenantSlug.replace(/[^a-zA-Z0-9_-]/g, "");
        return {
          buffer: xlsxBuffer,
          filename: `procureflow-analytics-${safeSlug || "report"}-${dateStamp}.xlsx`,
        };
      }
    );

    return new NextResponse(new Uint8Array(buffer), {
      status: 200,
      headers: {
        "Content-Type":
          "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Content-Length": String(buffer.length),
        "Cache-Control": "no-store",
        "X-Request-Id": requestId,
      },
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
