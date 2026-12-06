import { z } from "zod";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { fail, getRequestId, ok } from "@/server/http/response";
import { transferStock } from "@/server/modules/inventory/inventory.service";

const transferStockSchema = z.object({
  sourceWarehouseId: z.string().uuid(),
  destinationWarehouseId: z.string().uuid(),
  productId: z.string().uuid(),
  quantity: z.coerce.number().positive("Transfer quantity must be greater than zero."),
  batchNumber: z.string().trim().max(100).optional().nullable(),
  reason: z.string().trim().max(500).optional().nullable(),
});

export async function POST(req: Request) {
  const requestId = getRequestId(req);
  try {
    const body = await parseJsonBody(req, transferStockSchema);
    return await withAuthorizedTenant(req, "inventory:manage", async ({ user, tx }) => {
      const result = await transferStock(tx, {
        tenantId: user.tenantId,
        sourceWarehouseId: body.sourceWarehouseId,
        destinationWarehouseId: body.destinationWarehouseId,
        productId: body.productId,
        quantity: body.quantity,
        batchNumber: body.batchNumber ?? null,
        reason: body.reason ?? null,
        actorUserId: user.userId,
        actorRole: user.role,
        requestId,
        ipAddress: getClientIp(req),
      });

      return ok(result, { status: 201, requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
