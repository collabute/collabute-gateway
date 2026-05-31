import { and, eq } from 'drizzle-orm';
import type { DrizzleService } from '@/database/drizzle.service';
import { taskProviderConnections } from '@/database/schema';

export type TaskProviderSyncMeta = {
  lastSyncedAt: string | null;
  lastSyncError: string | null;
};

export async function getTaskProviderSyncMeta(
  drizzle: DrizzleService,
  organizationId: string,
  providerType: 'LINEAR' | 'JIRA',
): Promise<TaskProviderSyncMeta> {
  const [connection] = await drizzle.db
    .select({
      lastSyncSucceededAt: taskProviderConnections.lastSyncSucceededAt,
      lastSyncError: taskProviderConnections.lastSyncError,
    })
    .from(taskProviderConnections)
    .where(
      and(
        eq(taskProviderConnections.organizationId, organizationId),
        eq(taskProviderConnections.providerType, providerType),
      ),
    )
    .limit(1);

  return {
    lastSyncedAt: connection?.lastSyncSucceededAt?.toISOString() ?? null,
    lastSyncError: connection?.lastSyncError ?? null,
  };
}
