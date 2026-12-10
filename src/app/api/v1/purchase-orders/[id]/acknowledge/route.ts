import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { assertSupplierScope, withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { purchaseOrders } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";

const acknowledgePoSchema = z.object({
  expectedDeliveryDate: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "expectedDeliveryDate must be YYYY-MM-DD.")
    .optional(),
  notes: z.string().trim().max(500).optional(),
});

async function parseOptionalAckBody(req: Request) {
  const raw = await req.text();
  if (!raw.trim()) return {};
  try {
    return acknowledgePoSchema.parse(JSON.parse(raw));
  } catch (err) {
    if (err instanceof z.ZodError) throw err;
    throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid JSON request body.", 400);
  }
}

export async function POST(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const requestId = getRequestId(req);
  try {
    const { id } = await context.params;
    const parsedId = uuidSchema.safeParse(id);
    if (!parsedId.success) {
      throw new AppError(ERROR_CODES.VALIDATION_ERROR, "Invalid Purchase Order ID.", 400);
    }

    const body = await parseOptionalAckBody(req);

    return await withAuthorizedTenant(
      req,
      "po:acknowledge",
      async ({ user, tx }) => {
        if (user.role !== "SUPPLIER") {
          throw new AppError(
            ERROR_CODES.FORBIDDEN,
            "Only the assigned supplier can acknowledge an issued Purchase Order.",
            403
          );
        }

        const [po] = await tx
          .select()
          .from(purchaseOrders)
          .where(
            and(eq(purchaseOrders.id, parsedId.data), eq(purchaseOrders.tenantId, user.tenantId))
          );

        if (!po) {
          throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase Order not found.", 404);
        }

        assertSupplierScope(user, po.supplierId);

        if (po.status !== "ISSUED") {
          throw new AppError(
            ERROR_CODES.INVALID_STATE_TRANSITION,
            `Only ISSUED purchase orders can be acknowledged (current status: '${po.status}').`,
            400
          );
        }

        const now = new Date();
        const [updatedPo] = await tx
          .update(purchaseOrders)
          .set({
            status: "ACKNOWLEDGED",
            ...(body.expectedDeliveryDate
              ? { expectedDeliveryDate: body.expectedDeliveryDate }
              : {}),
            updatedAt: now,
          })
          .where(and(eq(purchaseOrders.id, po.id), eq(purchaseOrders.tenantId, user.tenantId)))
          .returning();

        await recordAudit(tx, {
          tenantId: user.tenantId,
          actorUserId: user.userId,
          actorRole: user.role,
          action: "PURCHASE_ORDER_ACKNOWLEDGED",
          entityType: "PURCHASE_ORDER",
          entityId: po.id,
          beforeState: {
            status: po.status,
            expectedDeliveryDate: po.expectedDeliveryDate,
          },
          afterState: {
            status: updatedPo.status,
            expectedDeliveryDate: updatedPo.expectedDeliveryDate,
            notes: body.notes ?? null,
          },
          ipAddress: getClientIp(req),
          requestId,
        });

        await createNotifications(tx, {
          tenantId: user.tenantId,
          userIds: [po.createdBy],
          title: `PO ${po.poNumber} Acknowledged`,
          message: `Purchase Order ${po.poNumber} (Rev #${po.revisionNumber}) was acknowledged. Expected delivery: ${updatedPo.expectedDeliveryDate}.`,
          type: "PO_ACKNOWLEDGED",
          entityType: "PURCHASE_ORDER",
          entityId: po.id,
        });

        return ok(updatedPo, { requestId });
      }
    );
  } catch (err) {
    return fail(err, requestId);
  }
}
