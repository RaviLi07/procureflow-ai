import { paginationQuerySchema, uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import {
  createGrnDraft,
  createGrnDraftSchema,
  listGrns,
} from "@/server/modules/grns/grn.service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "grn:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      const status = url.searchParams.get("status")?.trim() || null;
      const purchaseOrderId = url.searchParams.get("purchaseOrderId")?.trim() || null;
      const warehouseId = url.searchParams.get("warehouseId")?.trim() || null;

      if (purchaseOrderId && !uuidSchema.safeParse(purchaseOrderId).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid purchaseOrderId.", 400);
      }
      if (warehouseId && !uuidSchema.safeParse(warehouseId).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid warehouseId.", 400);
      }

      const { rows, total } = await listGrns(tx, user, {
        page,
        pageSize,
        search,
        status,
        purchaseOrderId,
        warehouseId,
      });

      return ok(rows, {
        requestId,
        pagination: { page, pageSize, total },
      });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const body = await parseJsonBody(req, createGrnDraftSchema);
    return await withAuthorizedTenant(req, "grn:manage", async ({ user, tx }) => {
      const created = await createGrnDraft(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        input: body,
        requestId,
        ipAddress: getClientIp(req),
      });

      return ok(created, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
