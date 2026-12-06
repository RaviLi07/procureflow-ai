import { notifications } from "@/server/db/schema";
import type { AppDatabase } from "@/server/db/client";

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

  await tx.insert(notifications).values(
    uniqueUsers.map((userId) => ({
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
