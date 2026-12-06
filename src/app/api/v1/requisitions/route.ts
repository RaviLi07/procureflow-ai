import { paginationQuerySchema, uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES, REQUISITION_STATUSES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import {
  createRequisition,
  createRequisitionSchema,
  listRequisitions,
} from "@/server/modules/requisitions/requisition.service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "requisitions:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      const statusParam = url.searchParams.get("status")?.trim() || null;
      if (
        statusParam &&
        !(REQUISITION_STATUSES as readonly string[]).includes(statusParam)
      ) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          `Invalid requisition status '${statusParam}'.`,
          400
        );
      }

      const departmentIdParam = url.searchParams.get("departmentId")?.trim() || null;
      if (departmentIdParam && !uuidSchema.safeParse(departmentIdParam).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid departmentId.", 400);
      }

      const { items, total } = await listRequisitions(tx, user, {
        page,
        pageSize,
        search,
        status: statusParam,
        departmentId: departmentIdParam,
      });

      return ok(items, {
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
    return await withAuthorizedTenant(req, "requisitions:create", async ({ user, tx }) => {
      const body = await parseJsonBody(req, createRequisitionSchema);
      const created = await createRequisition(tx, user, body, {
        ipAddress: getClientIp(req),
        requestId,
      });
      return ok(created, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
