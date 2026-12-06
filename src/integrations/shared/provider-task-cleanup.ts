import { and, eq, inArray } from 'drizzle-orm';
import type { DrizzleService } from '@/database/drizzle.service';
import { externalTaskComments, externalTasks } from '@/database/schema';

type Transaction = Parameters<Parameters<DrizzleService['db']['transaction']>[0]>[0];

/**
 * Deletes an organization's cached tasks from one provider, comments first.
 *
 * Runs inside the disconnect transaction. This is what the retired task
 * service did on disconnect: only that provider's `external_tasks` rows (and
 * their `external_task_comments`) go; native COLLABUTE tasks stay.
 */
export async function deleteCachedProviderTasks(
  tx: Transaction,
  organizationId: string,
  providerType: 'LINEAR' | 'JIRA',
): Promise<number> {
  const scope = and(
    eq(externalTasks.organizationId, organizationId),
    eq(externalTasks.providerType, providerType),
  );
  const tasks = await tx.select({ id: externalTasks.id }).from(externalTasks).where(scope);
  if (tasks.length === 0) return 0;

  const taskIds = tasks.map((task) => task.id);
  await tx
    .delete(externalTaskComments)
    .where(inArray(externalTaskComments.externalTaskId, taskIds));
  await tx.delete(externalTasks).where(scope);
  return taskIds.length;
}
