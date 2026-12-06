import { z } from "zod";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { adjustStock } from "@/server/modules/inventory/inventory.service";

const adjustStockSchema = z.object({
  warehouseId: z.string().uuid(),
  productId: z.string().uuid(),
  adjustmentType: z.enum(["ADJUSTMENT_IN", "ADJUSTMENT_OUT"]).optional(),
  direction: z.enum(["IN", "OUT"]).optional(),
  quantity: z.coerce.number().positive("Adjustment quantity must be greater than zero."),
  unitCost: z.coerce.number().nonnegative().optional().nullable(),
  batchNumber: z.string().trim().max(100).optional().nullable(),
  reason: z
    .string()
    .trim()
    .min(3, "Adjustment reason is required (min 3 characters).")
    .max(500),
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const body = await parseJsonBody(req, adjustStockSchema);
    const resolvedType =
      body.adjustmentType ??
      (body.direction === "IN"
        ? "ADJUSTMENT_IN"
        : body.direction === "OUT"
          ? "ADJUSTMENT_OUT"
          : null);

    if (!resolvedType) {
      throw new AppError(
        ERROR_CODES.VALIDATION_ERROR,
        "Either adjustmentType ('ADJUSTMENT_IN' | 'ADJUSTMENT_OUT') or direction ('IN' | 'OUT') is required.",
        400
      );
    }

    return await withAuthorizedTenant(req, "inventory:manage", async ({ user, tx }) => {
      const movement = await adjustStock(tx, {
        tenantId: user.tenantId,
        warehouseId: body.warehouseId,
        productId: body.productId,
        adjustmentType: resolvedType,
        quantity: body.quantity,
        unitCost: body.unitCost ?? null,
        batchNumber: body.batchNumber ?? null,
        reason: body.reason,
        actorUserId: user.userId,
        actorRole: user.role,
        requestId,
        ipAddress: getClientIp(req),
      });

      return ok(movement, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
