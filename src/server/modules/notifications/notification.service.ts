import { and, eq, inArray } from "drizzle-orm";
import { memberships, notifications, roles } from "@/server/db/schema";
import type { AppDatabase } from "@/server/db/client";

/**
 * Only explicit external-facing notification types may ever be delivered to
 * accounts holding the SUPPLIER role. Internal operational, approval, ledger,
 * comparison, and match events are strictly blocked from external supplier inboxes.
 */
const SUPPLIER_ALLOWED_NOTIFICATION_TYPES = new Set<string>([
  "RFQ_PUBLISHED",
  "PO_ISSUED",
  "SUPPLIER_VERIFICATION",
  "INVOICE_REJECTED",
]);

export interface NotificationInput {
  tenantId: string;
  userIds: string[];
  title: string;
  message: string;
  type: string;
  entityType?: string;
  entityId?: string;
}

export async function createNotifications(tx: AppDatabase, input: NotificationInput): Promise<void> {
  const uniqueUsers = Array.from(new Set(input.userIds.filter(Boolean)));
  if (uniqueUsers.length === 0) return;

  const activeMembers = await tx
    .select({
      userId: memberships.userId,
      roleKey: roles.key,
    })
    .from(memberships)
    .innerJoin(roles, eq(memberships.roleId, roles.id))
    .where(
      and(
        eq(memberships.tenantId, input.tenantId),
        eq(memberships.status, "ACTIVE"),
        inArray(memberships.userId, uniqueUsers)
      )
    );

  const allowSupplier = SUPPLIER_ALLOWED_NOTIFICATION_TYPES.has(input.type);
  const eligibleUsers = Array.from(
    new Set(
      activeMembers
        .filter((member) => allowSupplier || member.roleKey !== "SUPPLIER")
        .map((member) => member.userId)
    )
  );

  if (eligibleUsers.length === 0) return;

  await tx.insert(notifications).values(
    eligibleUsers.map((userId) => ({
      tenantId: input.tenantId,
      userId,
      title: input.title,
      message: input.message,
      type: input.type,
      entityType: input.entityType ?? null,
      entityId: input.entityId ?? null,
    }))
  );
}
