import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { uuidSchema } from "@/lib/contracts/api";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { withAuthorizedTenant } from "@/server/auth/guard";
import { getClientIp } from "@/server/auth/rate-limit";
import { purchaseOrders } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";
import { recordAudit } from "@/server/modules/audit/audit.service";
import { createNotifications } from "@/server/modules/notifications/notification.service";

const approvePoSchema = z.object({
  comments: z.string().trim().max(500).optional(),
});

async function parseOptionalApproveBody(req: Request) {
  const raw = await req.text();
  if (!raw.trim()) return {};
  try {
    return approvePoSchema.parse(JSON.parse(raw));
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

    const body = await parseOptionalApproveBody(req);

    return await withAuthorizedTenant(req, "po:approve", async ({ user, tx }) => {
      const [po] = await tx
        .select()
        .from(purchaseOrders)
        .where(
          and(eq(purchaseOrders.id, parsedId.data), eq(purchaseOrders.tenantId, user.tenantId))
        );

      if (!po) {
        throw new AppError(ERROR_CODES.NOT_FOUND, "Purchase Order not found.", 404);
      }

      if (po.status !== "DRAFT" && po.status !== "PENDING_APPROVAL") {
        throw new AppError(
          ERROR_CODES.INVALID_STATE_TRANSITION,
          `Purchase Order '${po.poNumber}' in status '${po.status}' cannot be approved.`,
          400
        );
      }

      const now = new Date();
      const [updatedPo] = await tx
        .update(purchaseOrders)
        .set({
          status: "APPROVED",
          approvedBy: user.userId,
          approvedAt: now,
          updatedAt: now,
        })
        .where(and(eq(purchaseOrders.id, po.id), eq(purchaseOrders.tenantId, user.tenantId)))
        .returning();

      await recordAudit(tx, {
        tenantId: user.tenantId,
        actorUserId: user.userId,
        actorRole: user.role,
        action: "PURCHASE_ORDER_APPROVED",
        entityType: "PURCHASE_ORDER",
        entityId: po.id,
        beforeState: { status: po.status, approvedBy: po.approvedBy },
        afterState: {
          status: updatedPo.status,
          approvedBy: updatedPo.approvedBy,
          approvedAt: updatedPo.approvedAt?.toISOString() ?? null,
          comments: body.comments ?? null,
        },
        ipAddress: getClientIp(req),
        requestId,
      });

      await createNotifications(tx, {
        tenantId: user.tenantId,
        userIds: [po.createdBy],
        title: `PO ${po.poNumber} Approved`,
        message: `Purchase Order ${po.poNumber} (Rev #${po.revisionNumber}) has been approved and is ready to issue.`,
        type: "PO_APPROVED",
        entityType: "PURCHASE_ORDER",
        entityId: po.id,
      });

      return ok(updatedPo, { requestId });
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
