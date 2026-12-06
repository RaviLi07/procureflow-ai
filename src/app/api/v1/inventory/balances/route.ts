import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { getStockBalances } from "@/server/modules/inventory/inventory.service";

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, "inventory:read", async ({ user, tx }) => {
      const url = new URL(req.url);
      const warehouseId = url.searchParams.get("warehouseId")?.trim() || null;
      const productId = url.searchParams.get("productId")?.trim() || null;
      const batchNumber = url.searchParams.get("batchNumber")?.trim() || null;
      const search = url.searchParams.get("search")?.trim() || null;
      const includeZeroParam = url.searchParams.get("includeZero")?.trim().toLowerCase();

      if (warehouseId && !uuidSchema.safeParse(warehouseId).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid warehouseId.", 400);
      }
      if (productId && !uuidSchema.safeParse(productId).success) {
        throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid productId.", 400);
      }

      const includeZero =
        includeZeroParam === "false" ? false : includeZeroParam === "true" ? true : true;

      const result = await getStockBalances(tx, user.tenantId, {
        warehouseId,
        productId,
        batchNumber,
        search,
        includeZero,
      });

      return ok(result, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
