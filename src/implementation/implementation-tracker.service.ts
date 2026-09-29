import { Injectable, Logger } from '@nestjs/common';
import { and, eq, or } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { externalTasks, type ImplementationRun } from '@/database/schema';

export const IMPLEMENTATION_TRACKER_STATUS = {
  inProgress: 'In Progress',
  inReview: 'In Review',
  done: 'Done',
} as const;

export type ImplementationTrackerStatus =
  (typeof IMPLEMENTATION_TRACKER_STATUS)[keyof typeof IMPLEMENTATION_TRACKER_STATUS];

export interface ResolvedImplementationTask {
  id: string;
  providerType: string;
  externalId: string;
  providerMetadata: Record<string, unknown> | null;
}

@Injectable()
export class ImplementationTrackerService {
  private readonly logger = new Logger(ImplementationTrackerService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly config: ConfigService,
  ) {}

  async notifyTracker(
    run: Pick<ImplementationRun, 'organizationId' | 'taskId' | 'id'>,
    input: { comment?: string; status?: ImplementationTrackerStatus },
  ): Promise<void> {
    const comment = input.comment?.trim();
    const status = input.status;
    if (!comment && !status) return;

    try {
      const resolved = await this.resolveExternalTask(run);
      if (!resolved) return;

      const provider =
        resolved.providerType === 'LINEAR'
          ? 'linear'
          : resolved.providerType === 'JIRA'
            ? 'jira'
            : null;
      if (!provider) return;

      const body: Record<string, unknown> = {};
      if (comment) body.addComment = comment;
      if (status) body.status = status;

      await this.callInternalService(
        'TASK_SERVICE_URL',
        `/internal/${provider}/issues/${encodeURIComponent(resolved.externalId)}`,
        run.organizationId,
        { method: 'PATCH', body },
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : 'tracker failed';
      this.logger.warn(`Tracker update failed for ${run.id}: ${message}`);
    }
  }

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

  async notifySlack(
    organizationId: string,
    userId: string | null,
    text: string,
  ): Promise<void> {
    if (!userId) return;
    await this.callInternalService(
      'COMMUNICATION_SERVICE_URL',
      '/internal/slack/dm',
      organizationId,
      { method: 'POST', body: { userId, text } },
    );
  }

  async callInternalService(
    urlKey: 'TASK_SERVICE_URL' | 'COMMUNICATION_SERVICE_URL',
    path: string,
    organizationId: string,
    options: { method: 'POST' | 'PATCH'; body: Record<string, unknown> },
  ): Promise<void> {
    const baseUrl = this.config.get(urlKey);
    const internalKey = this.config.get('INTERNAL_SERVICE_KEY');
    if (!baseUrl || !internalKey) return;

    try {
      const response = await fetch(`${baseUrl.replace(/\/+$/, '')}${path}`, {
        method: options.method,
        headers: {
          'Content-Type': 'application/json',
          'x-internal-service-key': internalKey,
          'x-organization-id': organizationId,
        },
        body: JSON.stringify(options.body),
      });
      if (!response.ok) {
        this.logger.warn(`${urlKey} ${options.method} ${path} failed: ${response.status}`);
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'request failed';
      this.logger.warn(`${urlKey} ${options.method} ${path} error: ${message}`);
    }
  }
}
