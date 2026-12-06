import { auditLogs } from "@/server/db/schema";
import type { AppDatabase } from "@/server/db/client";

export interface AuditEntryInput {
  tenantId: string | null;
  actorUserId: string | null;
  actorRole: string | null;
  action: string;
  entityType: string;
  entityId?: string | null;
  beforeState?: Record<string, unknown> | null;
  afterState?: Record<string, unknown> | null;
  ipAddress?: string | null;
  requestId?: string | null;
}

export async function recordAudit(tx: AppDatabase, entry: AuditEntryInput): Promise<void> {
  await tx.insert(auditLogs).values({
    tenantId: entry.tenantId,
    actorUserId: entry.actorUserId,
    actorRole: entry.actorRole,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId ?? null,
    beforeState: entry.beforeState ?? null,
    afterState: entry.afterState ?? null,
    ipAddress: entry.ipAddress ?? null,
    requestId: entry.requestId ?? null,
  });
}
