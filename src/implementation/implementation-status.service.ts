import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  agentWriteProposals,
  codingAgentConnections,
  externalTasks,
  githubInstallations,
  implementationRuns,
  type CodingAgentProvider,
  type ImplementationRun,
} from '@/database/schema';
import { InboxService } from '@/product/inbox/inbox.service';
import { CodingAgentAdapterRegistry } from './adapters/adapter.registry';
import { isRejectedKeyError, markConnectionKeyRejected } from './coding-agent-key-health';
import {
  applyGithubPrToRun,
  buildPrReadyComment,
  mergeTaskPrMetadata,
  parseGithubPullRequestPayload,
  pickMatchingRun,
  POLLABLE_RUN_STATUSES,
  PR_MATCH_RUN_STATUSES,
  resolvePolledStatus,
  sanitizeImplementationError,
  type AppliedImplementationStatus,
} from './implementation-close-loop';
import {
  IMPLEMENTATION_TRACKER_STATUS,
  ImplementationTrackerService,
} from './implementation-tracker.service';

@Injectable()
export class ImplementationStatusService {
  private readonly logger = new Logger(ImplementationStatusService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly adapters: CodingAgentAdapterRegistry,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly inbox: InboxService,
    private readonly tracker: ImplementationTrackerService,
  ) {}

  async pollActiveRuns(): Promise<{ polled: number; becameReady: number }> {
    const runs = await this.drizzle.db
      .select()
      .from(implementationRuns)
      .where(inArray(implementationRuns.status, POLLABLE_RUN_STATUSES));

    let becameReady = 0;
    for (const run of runs) {
      try {
        const applied = await this.pollRun(run);
        if (applied?.becamePrReady) becameReady += 1;
      } catch (error) {
        if (isRejectedKeyError(error)) {
          await markConnectionKeyRejected(this.drizzle, run.organizationId, run.provider).catch(
            () => undefined,
          );
        }
        const message = sanitizeImplementationError(
          error instanceof Error ? error.message : 'poll failed',
        );
        this.logger.warn(`Implementation poll failed for ${run.id}: ${message}`);
      }
    }

    return { polled: runs.length, becameReady };
  }

  async handleGithubPullRequest(payload: Record<string, unknown>): Promise<void> {
    const parsed = parseGithubPullRequestPayload(payload);
    if (!parsed) return;

    const [installation] = await this.drizzle.db
      .select({ organizationId: githubInstallations.organizationId })
      .from(githubInstallations)
      .where(eq(githubInstallations.installationId, parsed.installationId))
      .limit(1);
    if (!installation) return;

    const candidates = await this.drizzle.db
      .select()
      .from(implementationRuns)
      .where(
        and(
          eq(implementationRuns.organizationId, installation.organizationId),
          inArray(implementationRuns.status, PR_MATCH_RUN_STATUSES),
        ),
      )
      .orderBy(desc(implementationRuns.updatedAt));

    const run = pickMatchingRun(candidates, parsed);
    if (!run) return;

    await this.persistStatus(run, applyGithubPrToRun(run, parsed));
  }

  private async pollRun(run: ImplementationRun): Promise<AppliedImplementationStatus | null> {
    if (!run.externalRunId) return null;

    const apiKey = await this.decryptConnectionKey(run.organizationId, run.provider);
    const polled = await this.adapters.get(run.provider).getStatus(apiKey, run.externalRunId);
    return this.persistStatus(run, resolvePolledStatus(run, polled));
  }

  private async persistStatus(
    run: ImplementationRun,
    applied: AppliedImplementationStatus,
  ): Promise<AppliedImplementationStatus> {
    const unchanged =
      applied.status === run.status &&
      applied.prUrl === run.prUrl &&
      applied.branch === run.branch &&
      applied.error === run.error;
    if (unchanged) return applied;

    const [updated] = await this.drizzle.db
      .update(implementationRuns)
      .set({
        status: applied.status,
        prUrl: applied.prUrl,
        branch: applied.branch,
        error: applied.error ? sanitizeImplementationError(applied.error) : null,
      })
      .where(and(eq(implementationRuns.id, run.id), eq(implementationRuns.status, run.status)))
      .returning({ id: implementationRuns.id });

    if (!updated) {
      return { ...applied, becamePrReady: false };
    }

    if (applied.prUrl && (applied.becamePrReady || applied.prUrl !== run.prUrl)) {
      try {
        await this.attachPrToTask({ ...run, ...applied, prUrl: applied.prUrl });
      } catch (error) {
        const message = error instanceof Error ? error.message : 'attach failed';
        this.logger.warn(`Could not write PR URL onto task for ${run.id}: ${message}`);
      }
    }

    if (applied.becamePrReady && applied.prUrl) {
      await this.notifyPrReady({ ...run, ...applied, prUrl: applied.prUrl });
    }

    return applied;
  }

  private async notifyPrReady(
    run: ImplementationRun & { prUrl: string },
  ): Promise<void> {
    const [proposal] = await this.drizzle.db
      .select({ userId: agentWriteProposals.userId, payload: agentWriteProposals.payload })
      .from(agentWriteProposals)
      .where(eq(agentWriteProposals.id, run.proposalId))
      .limit(1);

    const followUp = proposal?.payload.followUp === true;
    const comment = buildPrReadyComment(run.prUrl, followUp);

    await Promise.allSettled([
      this.tracker.notifyTracker(run, {
        comment,
        status: IMPLEMENTATION_TRACKER_STATUS.inReview,
      }),
      this.tracker.notifySlack(run.organizationId, proposal?.userId ?? null, comment),
      this.notifyInbox(run, proposal?.userId ?? null, followUp, comment),
    ]);
  }

  private async notifyInbox(
    run: ImplementationRun & { prUrl: string },
    userId: string | null,
    followUp: boolean,
    description: string,
  ): Promise<void> {
    if (!userId) return;

    try {
      const resolved = await this.tracker.resolveExternalTask(run);
      await this.inbox.create({
        userId,
        organizationId: run.organizationId,
        type: 'TASK_UPDATED',
        category: 'TICKET_UPDATE',
        sourceType: 'EXTERNAL_TASK',
        sourceId: resolved?.id ?? run.taskId,
        actionUrl: run.prUrl,
        title: followUp
          ? 'Follow-up implementation PR is ready'
          : 'Implementation PR is ready',
        description,
        metadata: {
          implementationRunId: run.id,
          prUrl: run.prUrl,
          provider: run.provider,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'inbox failed';
      this.logger.warn(`Could not create inbox notification for ${run.id}: ${message}`);
    }
  }

  private async attachPrToTask(run: ImplementationRun & { prUrl: string }): Promise<void> {
    const resolved = await this.tracker.resolveExternalTask(run);
    if (!resolved) return;

    await this.drizzle.db
      .update(externalTasks)
      .set({
        providerMetadata: mergeTaskPrMetadata(resolved.providerMetadata, {
          prUrl: run.prUrl,
          branch: run.branch,
          runId: run.id,
        }),
      })
      .where(eq(externalTasks.id, resolved.id));
  }

  private async decryptConnectionKey(
    organizationId: string,
    provider: CodingAgentProvider,
  ): Promise<string> {
    const [connection] = await this.drizzle.db
      .select()
      .from(codingAgentConnections)
      .where(
        and(
          eq(codingAgentConnections.organizationId, organizationId),
          eq(codingAgentConnections.provider, provider),
        ),
      )
      .orderBy(desc(codingAgentConnections.isDefault), desc(codingAgentConnections.updatedAt))
      .limit(1);

    if (!connection) {
      throw new Error(`No ${provider} connection for this organization`);
    }

    return this.tokenEncryption.decrypt(connection.encryptedApiKey);
  }
}
