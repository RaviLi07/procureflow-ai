import { paginationQuerySchema, uuidSchema } from "@/lib/contracts/api";
import {
  ERROR_CODES,
  STOCK_MOVEMENT_TYPES,
  type StockMovementType,
} from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { getStockLedger } from "@/server/modules/inventory/inventory.service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "inventory:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const { page, pageSize, search } = paginationQuerySchema.parse({
        page: url.searchParams.get("page") ?? undefined,
        pageSize: url.searchParams.get("pageSize") ?? undefined,
        search: url.searchParams.get("search") ?? undefined,
      });

      const warehouseId = url.searchParams.get("warehouseId")?.trim() || null;
      const productId = url.searchParams.get("productId")?.trim() || null;
      const movementTypeParam = url.searchParams.get("movementType")?.trim() || null;
      const batchNumber = url.searchParams.get("batchNumber")?.trim() || null;

      if (warehouseId && !uuidSchema.safeParse(warehouseId).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid warehouseId.", 400);
      }
      if (productId && !uuidSchema.safeParse(productId).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid productId.", 400);
      }
      if (
        movementTypeParam &&
        !(STOCK_MOVEMENT_TYPES as readonly string[]).includes(movementTypeParam)
      ) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          `Invalid movementType '${movementTypeParam}'.`,
          400
        );
      }

      const { rows, total } = await getStockLedger(tx, user.tenantId, {
        page,
        pageSize,
        search,
        warehouseId,
        productId,
        movementType: (movementTypeParam as StockMovementType | null) ?? null,
        batchNumber,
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
