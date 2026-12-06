import { Injectable } from '@nestjs/common';
import { and, eq, or } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { externalTasks, type ImplementationRun } from '@/database/schema';

export interface ResolvedImplementationTask {
  id: string;
  providerType: string;
  externalId: string;
  providerMetadata: Record<string, unknown> | null;
}

@Injectable()
export class ImplementationTrackerService {
  constructor(private readonly drizzle: DrizzleService) {}

  async resolveExternalTask(
    run: Pick<ImplementationRun, 'organizationId' | 'taskId'>,
  ): Promise<ResolvedImplementationTask | null> {
    const [resolved] = await this.drizzle.db
      .select({
        id: externalTasks.id,
        providerType: externalTasks.providerType,
        externalId: externalTasks.externalId,
        providerMetadata: externalTasks.providerMetadata,
      })
      .from(externalTasks)
      .where(
        and(
          eq(externalTasks.organizationId, run.organizationId),
          or(
            eq(externalTasks.id, run.taskId),
            eq(externalTasks.externalId, run.taskId),
            eq(externalTasks.externalKey, run.taskId),
          )!,
        ),
      )
      .limit(1);

    return resolved ?? null;
  }
}
