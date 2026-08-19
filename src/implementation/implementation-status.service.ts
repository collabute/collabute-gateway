import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { ConfigService } from '@/core/config/config.service';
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
import { CodingAgentAdapterRegistry } from './adapters/adapter.registry';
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

@Injectable()
export class ImplementationStatusService {
  private readonly logger = new Logger(ImplementationStatusService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly adapters: CodingAgentAdapterRegistry,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly config: ConfigService,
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
      this.commentOnTask(run, comment),
      this.notifySlack(run.organizationId, proposal?.userId ?? null, comment),
    ]);
  }

  private async attachPrToTask(run: ImplementationRun & { prUrl: string }): Promise<void> {
    const resolved = await this.resolveExternalTask(run);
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

  private async commentOnTask(run: ImplementationRun, comment: string): Promise<void> {
    const resolved = await this.resolveExternalTask(run);
    if (!resolved) return;

    const provider =
      resolved.providerType === 'LINEAR' ? 'linear' : resolved.providerType === 'JIRA' ? 'jira' : null;
    if (!provider) return;

    await this.callInternalService(
      'TASK_SERVICE_URL',
      `/internal/${provider}/issues/${encodeURIComponent(resolved.externalId)}`,
      run.organizationId,
      { method: 'PATCH', body: { addComment: comment } },
    );
  }

  private async resolveExternalTask(run: ImplementationRun): Promise<{
    id: string;
    providerType: string;
    externalId: string;
    providerMetadata: Record<string, unknown> | null;
  } | null> {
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

  private async notifySlack(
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

  private async callInternalService(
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
        this.logger.warn(
          `${urlKey} ${options.method} ${path} failed: ${response.status}`,
        );
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'request failed';
      this.logger.warn(`${urlKey} ${options.method} ${path} error: ${message}`);
    }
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
