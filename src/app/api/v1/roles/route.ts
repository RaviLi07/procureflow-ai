import { ROLE_KEYS } from "@/lib/contracts/enums";
import { getRoleLabel, ROLE_PERMISSION_MATRIX } from "@/lib/contracts/rbac";
import { requireAuth } from "@/server/auth/guard";
import { withSystemDb } from "@/server/db/client";
import { roles } from "@/server/db/schema";
import { fail, getRequestId, ok } from "@/server/http/response";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    await requireAuth(req);

    const dbRoles = await withSystemDb(async (tx) => tx.select().from(roles));
    const dbRoleByKey = new Map(dbRoles.map((r) => [r.key, r]));

    const payload = ROLE_KEYS.map((key) => {
      const dbRole = dbRoleByKey.get(key);
      return {
        id: dbRole?.id ?? null,
        key,
        name: dbRole?.name ?? getRoleLabel(key),
        description: dbRole?.description ?? `System role: ${getRoleLabel(key)}`,
        isSystem: dbRole?.isSystem ?? true,
        permissions: ROLE_PERMISSION_MATRIX[key],
      };
    });

    return ok(payload, { requestId });
  } catch (err) {
    return fail(err, requestId);
  }
}
