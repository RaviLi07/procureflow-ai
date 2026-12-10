import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { ERROR_CODES } from "@/lib/contracts/enums";
import { parseJsonBody, withAuthorizedTenant } from "@/server/auth/guard";
import { notifications } from "@/server/db/schema";
import { AppError, fail, getRequestId, ok } from "@/server/http/response";

const markNotificationsReadSchema = z
  .object({
    ids: z.array(z.string().uuid()).min(1).max(100).optional(),
    markAllRead: z.boolean().optional(),
  })
  .refine((val) => val.markAllRead === true || (val.ids && val.ids.length > 0), {
    message: "Provide either non-empty 'ids' array or 'markAllRead: true'.",
  });

export async function GET(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, null, async ({ user, tx }) => {
      const url = new URL(req.url);
      const unreadOnlyParam = url.searchParams.get("unreadOnly");
      const limitRaw = url.searchParams.get("limit");

      let limit = 30;
      if (limitRaw !== null) {
        const parsedLimit = Number.parseInt(limitRaw, 10);
        if (!Number.isFinite(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            "limit must be an integer between 1 and 100.",
            400
          );
        }
        limit = parsedLimit;
      }

      const baseConditions: SQL[] = [
        eq(notifications.tenantId, user.tenantId),
        eq(notifications.userId, user.userId),
      ];

      const listConditions: SQL[] = [...baseConditions];
      if (unreadOnlyParam === "true" || unreadOnlyParam === "1") {
        listConditions.push(eq(notifications.isRead, false));
      }

      const items = await tx
        .select({
          id: notifications.id,
          title: notifications.title,
          message: notifications.message,
          type: notifications.type,
          entityType: notifications.entityType,
          entityId: notifications.entityId,
          isRead: notifications.isRead,
          createdAt: notifications.createdAt,
        })
        .from(notifications)
        .where(and(...listConditions))
        .orderBy(desc(notifications.createdAt))
        .limit(limit);

      const [{ unreadCount }] = await tx
        .select({ unreadCount: sql<number>`count(*)::int` })
        .from(notifications)
        .where(and(...baseConditions, eq(notifications.isRead, false)));

      return ok(
        {
          sessionUserId: user.userId,
          items,
          notifications: items,
          unreadCount,
        },
        { requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}

export async function PATCH(req: Request) {
  const requestId = getRequestId(req);
  try {
    return await withAuthorizedTenant(req, null, async ({ user, tx }) => {
      const body = await parseJsonBody(req, markNotificationsReadSchema);

      const conditions: SQL[] = [
        eq(notifications.tenantId, user.tenantId),
        eq(notifications.userId, user.userId),
        eq(notifications.isRead, false),
      ];

      if (!body.markAllRead && body.ids && body.ids.length > 0) {
        conditions.push(inArray(notifications.id, body.ids));
      }

      const updated = await tx
        .update(notifications)
        .set({ isRead: true })
        .where(and(...conditions))
        .returning();

      const [{ unreadCount }] = await tx
        .select({ unreadCount: sql<number>`count(*)::int` })
        .from(notifications)
        .where(
          and(
            eq(notifications.tenantId, user.tenantId),
            eq(notifications.userId, user.userId),
            eq(notifications.isRead, false)
          )
        );

      return ok(
        {
          updatedCount: updated.length,
          unreadCount,
        },
        { requestId }
      );
    });
  } catch (err) {
    return fail(err, requestId);
  }
}
