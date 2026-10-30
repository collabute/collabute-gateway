import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { AgentTokensService } from '@/agent/agent-tokens/agent-tokens.service';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { isUniqueViolation } from '@/database/pg-error.util';
import { DrizzleService } from '@/database/drizzle.service';
import {
  AGENT_WRITE_PROPOSAL_ACTION,
  agentWriteProposals,
  codingAgentConnections,
  implementationRuns,
  type AgentWriteProposal,
  type CodingAgentProvider,
  type ImplementationRun,
} from '@/database/schema';
import { isCodingAgentProvider } from '@/integrations/coding-agents/coding-agents.types';
import { CodingAgentAdapterRegistry } from './adapters/adapter.registry';
import type { McpServerAttachment } from './adapters/adapter.types';
import { ContextPackagerService } from './context-packager.service';
import {
  codingAgentLabel,
  isRejectedKeyError,
  markConnectionKeyRejected,
  rejectedKeyMessage,
} from './coding-agent-key-health';
import { githubRepoUrl } from './context-packager';
import { sanitizeImplementationError } from './implementation-close-loop';
import {
  IMPLEMENTATION_TRACKER_STATUS,
  ImplementationTrackerService,
} from './implementation-tracker.service';
import type { LaunchImplementationPayload } from './implementation.types';

@Injectable()
export class ImplementationLaunchService {
  private readonly logger = new Logger(ImplementationLaunchService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly adapters: CodingAgentAdapterRegistry,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly agentTokens: AgentTokensService,
    private readonly packager: ContextPackagerService,
    private readonly tracker: ImplementationTrackerService,
  ) {}

  async launchApprovedProposal(input: {
    proposalId: string;
    organizationId: string;
  }): Promise<{ runId: string; skipped?: boolean }> {
    const proposal = await this.loadProposal(input.proposalId, input.organizationId);
    if (proposal.actionType !== AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION) {
      return { runId: '', skipped: true };
    }
    if (proposal.status !== 'approved' && proposal.status !== 'executed') {
      this.logger.warn(
        `Skipping launch for proposal ${proposal.id} in status ${proposal.status}`,
      );
      return { runId: '', skipped: true };
    }

    const existing = await this.findExistingRun(proposal.id, input.organizationId);
    if (existing && shouldSkipVendorLaunch(existing)) {
      return { runId: existing.id, skipped: true };
    }

    const payload = parseLaunchPayload(proposal.payload);
    const run = existing
      ? await this.markQueued(existing.id)
      : await this.insertQueuedRun({
          organizationId: input.organizationId,
          proposalId: proposal.id,
          payload,
        });
    if (shouldSkipVendorLaunch(run)) {
      return { runId: run.id, skipped: true };
    }

    try {
      const apiKey = await this.decryptConnectionKey(input.organizationId, payload.provider);
      const adapter = this.adapters.get(payload.provider);
      const launchInput = {
        prompt: payload.prompt,
        repoUrl: githubRepoUrl(payload.repoFullName),
        baseBranch: payload.baseBranch,
        issueUrl: payload.issueUrl,
        prUrl: payload.prUrl,
        // Follow-ups get a fresh token too: the launch token expires after a day.
        mcpServers: adapter.acceptsMcpServers
          ? await this.mintMcpServers(proposal.userId, input.organizationId)
          : undefined,
      };
      const launched =
        payload.followUp && payload.sessionAgentId
          ? await adapter.followUp(apiKey, payload.sessionAgentId, launchInput)
          : await adapter.launch(apiKey, launchInput);

      await this.drizzle.db
        .update(implementationRuns)
        .set({
          status: 'running',
          externalRunId: launched.externalRunId,
          agentUrl: launched.agentUrl ?? payload.agentUrl ?? null,
          error: null,
        })
        .where(eq(implementationRuns.id, run.id));

      await this.drizzle.db
        .update(agentWriteProposals)
        .set({
          status: 'executed',
          executedAt: new Date(),
        })
        .where(eq(agentWriteProposals.id, proposal.id));

      try {
        await this.tracker.notifyTracker(run, {
          status: IMPLEMENTATION_TRACKER_STATUS.inProgress,
        });
      } catch (trackerError) {
        const trackerMessage =
          trackerError instanceof Error ? trackerError.message : 'tracker failed';
        this.logger.warn(`Tracker In Progress failed for ${run.id}: ${trackerMessage}`);
      }

      return { runId: run.id };
    } catch (error) {
      if (isRejectedKeyError(error)) {
        await markConnectionKeyRejected(this.drizzle, input.organizationId, payload.provider);
      }
      const message = sanitizeImplementationError(
        isRejectedKeyError(error)
          ? rejectedKeyMessage(payload.provider)
          : error instanceof Error
            ? error.message
            : 'Implementation launch failed',
      );
      this.logger.error(`Launch failed for proposal ${proposal.id}: ${message}`);
      await this.drizzle.db
        .update(implementationRuns)
        .set({ status: 'failed', error: message })
        .where(eq(implementationRuns.id, run.id));
      throw error;
    }
  }

  private async loadProposal(id: string, organizationId: string): Promise<AgentWriteProposal> {
    const [proposal] = await this.drizzle.db
      .select()
      .from(agentWriteProposals)
      .where(
        and(eq(agentWriteProposals.id, id), eq(agentWriteProposals.organizationId, organizationId)),
      )
      .limit(1);

    if (!proposal) {
      throw new NotFoundException(`Proposal ${id} not found`);
    }

    return proposal;
  }

  private async findExistingRun(
    proposalId: string,
    organizationId: string,
  ): Promise<ImplementationRun | undefined> {
    const [row] = await this.drizzle.db
      .select()
      .from(implementationRuns)
      .where(
        and(
          eq(implementationRuns.proposalId, proposalId),
          eq(implementationRuns.organizationId, organizationId),
        ),
      )
      .orderBy(desc(implementationRuns.createdAt))
      .limit(1);
    return row;
  }

  private async insertQueuedRun(input: {
    organizationId: string;
    proposalId: string;
    payload: LaunchImplementationPayload;
  }): Promise<ImplementationRun> {
    try {
      const [run] = await this.drizzle.db
        .insert(implementationRuns)
        .values({
          organizationId: input.organizationId,
          taskId: input.payload.taskId,
          proposalId: input.proposalId,
          provider: input.payload.provider,
          repoFullName: input.payload.repoFullName,
          promptSnapshot: input.payload.prompt,
          status: 'queued',
          // Follow-up uses the existing feature branch. New runs leave this null
          // until the adapter or GitHub webhook reports the real head — storing
          // the base branch here would false-match `main` PRs.
          branch: input.payload.followUp ? input.payload.baseBranch : null,
          prUrl: input.payload.prUrl ?? null,
        })
        .returning();

      if (!run) {
        throw new Error('Failed to create implementation run');
      }

      return run;
    } catch (error) {
      if (isUniqueViolation(error)) {
        const existing = await this.findExistingRun(input.proposalId, input.organizationId);
        if (existing) return existing;
      }
      throw error;
    }
  }

  private async markQueued(runId: string): Promise<ImplementationRun> {
    const [run] = await this.drizzle.db
      .update(implementationRuns)
      .set({ status: 'queued', error: null })
      .where(eq(implementationRuns.id, runId))
      .returning();

    if (!run) {
      throw new Error(`Implementation run ${runId} not found`);
    }

    return run;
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
      throw new Error(`${codingAgentLabel(provider)} isn't connected. Connect it in Integrations.`);
    }

    return this.tokenEncryption.decrypt(connection.encryptedApiKey);
  }

  private async mintMcpServers(
    userId: string,
    organizationId: string,
  ): Promise<McpServerAttachment[] | undefined> {
    const mcpUrl = this.packager.resolveMcpUrl();
    if (!mcpUrl) return undefined;

    const created = await this.agentTokens.createToken(userId, organizationId, {
      // Display-only: listed in Settings and signs the agent's notify.user messages.
      // Not "Collabute …": notify.user replaces labels naming Collabute or Flow.
      name: 'Implementation agent',
      expiresInDays: 1,
      scopes: [
        'memory:read',
        'meeting:read',
        'linear:read',
        'jira:read',
        'github:read',
        'write:propose',
        'notify:write',
      ],
    });

    return [
      {
        name: 'collabute',
        url: mcpUrl,
        headers: { Authorization: `Bearer ${created.token}` },
      },
    ];
  }
}

export function parseLaunchPayload(payload: Record<string, unknown>): LaunchImplementationPayload {
  const taskId = asString(payload.taskId);
  const provider = isCodingAgentProvider(payload.provider) ? payload.provider : null;
  const repoFullName = asString(payload.repoFullName);
  const baseBranch = asString(payload.baseBranch);
  const prompt = asString(payload.prompt);

  if (!taskId || !provider || !repoFullName || !baseBranch || !prompt) {
    throw new Error(
      'launch_implementation payload is missing taskId, provider, repoFullName, baseBranch, or prompt',
    );
  }

  return {
    taskId,
    provider,
    repoFullName,
    baseBranch,
    prompt,
    issueUrl: asString(payload.issueUrl),
    meetingId: asString(payload.meetingId),
    prUrl: asString(payload.prUrl),
    followUp: payload.followUp === true,
    sessionAgentId: asString(payload.sessionAgentId),
    agentUrl: asString(payload.agentUrl),
  };
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function shouldSkipVendorLaunch(run: Pick<ImplementationRun, 'externalRunId' | 'status'>): boolean {
  if (run.externalRunId) return true;
  return (
    run.status === 'running' ||
    run.status === 'awaiting_pr' ||
    run.status === 'pr_ready' ||
    run.status === 'in_review' ||
    run.status === 'changes_requested' ||
    run.status === 'delivered' ||
    run.status === 'cancelled'
  );
}
