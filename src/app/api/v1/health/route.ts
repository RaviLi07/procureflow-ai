import { sql } from "drizzle-orm";
import { ensureMigrated, getDbMode } from "@/server/db/client";
import { ok, fail, getRequestId } from "@/server/http/response";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    const db = await ensureMigrated();
    await db.execute(sql`SELECT 1 AS ok`);
    return ok(
      {
        status: "healthy",
        service: "procureflow-ai",
        dbMode: getDbMode(),
        timestamp: new Date().toISOString(),
      },
      { requestId }
    );
  } catch (err) {
    return fail(err, requestId);
  }
}
