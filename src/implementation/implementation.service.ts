import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { AgentProposalsService } from '@/agent/agent-proposals/agent-proposals.service';
import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { isUniqueViolation } from '@/database/pg-error.util';
import {
  INTERNAL_CONTEXT_HEADER,
  INTERNAL_CONTEXT_TTL_MS,
  signInternalContext,
} from '@/edge/proxy/internal-context';
import {
  AGENT_WRITE_PROPOSAL_ACTION,
  agentWriteProposals,
  codingAgentConnections,
  externalTasks,
  implementationRuns,
  type AgentWriteProposal,
  type CodingAgentProvider,
  type ImplementationRun,
} from '@/database/schema';
import {
  CODING_AGENT_LABELS,
  CODING_AGENT_NAMES,
  isCodingAgentProvider,
} from '@/integrations/coding-agents/coding-agents.types';
import { CodingAgentAdapterRegistry } from './adapters/adapter.registry';
import { ContextPackagerService } from './context-packager.service';
import { pickDefaultCodingAgent } from './default-coding-agent';
import {
  codingAgentLabel,
  isRejectedKeyError,
  markConnectionKeyRejected,
  rejectedKeyMessage,
} from './coding-agent-key-health';
import type {
  CreateImplementationBody,
  ImplementationListDto,
  ImplementationProposalDto,
  ImplementationRunDto,
  LaunchImplementationPayload,
} from './implementation.types';

@Injectable()
export class ImplementationService {
  private readonly logger = new Logger(ImplementationService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly packager: ContextPackagerService,
    private readonly proposals: AgentProposalsService,
    private readonly adapters: CodingAgentAdapterRegistry,
    private readonly tokenEncryption: TokenEncryptionService,
    private readonly config?: ConfigService,
  ) {}

  async createProposal(
    input: CreateImplementationBody & {
      organizationId: string;
      userId: string;
      /** Agents this user may launch. Omit only for internal callers that already checked. */
      allowedProviders?: readonly CodingAgentProvider[];
    },
  ): Promise<ImplementationProposalDto> {
    const taskId = await this.ensureImplementationTaskId(input);
    const followUpRun = input.followUp
      ? await this.resolveFollowUpRun(input.organizationId, taskId, input.runId)
      : null;

    // A follow-up continues the same agent session on the same PR. Another
    // vendor can't resume that session, and another repo or branch isn't the
    // same PR, so those come from the run, not the request.
    const packed = await this.packager.pack({
      organizationId: input.organizationId,
      userId: input.userId,
      taskId,
      repo: followUpRun ? followUpRun.repoFullName : input.repo,
      branch: followUpRun ? (followUpRun.branch ?? input.branch) : input.branch,
      provider: followUpRun ? followUpRun.provider : input.provider,
      prUrl: followUpRun?.prUrl,
    });
    const instructions = followUpRun ? input.prompt?.trim() : undefined;

    const provider = await this.resolveProvider({
      organizationId: input.organizationId,
      requested: packed.preferredProvider,
      allowed: input.allowedProviders,
    });

    const payload = {
      taskId: packed.task.id,
      provider,
      repoFullName: packed.repoFullName,
      baseBranch: packed.baseBranch,
      prompt: instructions
        ? `${packed.prompt}\n\n## What to change\n${instructions}`
        : packed.prompt,
      issueUrl: packed.task.externalUrl,
      meetingId: packed.task.meetingId,
      prUrl: followUpRun?.prUrl ?? null,
      followUp: Boolean(followUpRun),
      sessionAgentId: followUpRun?.externalRunId ?? null,
      agentUrl: followUpRun?.agentUrl ?? null,
    } satisfies LaunchImplementationPayload;

    await this.supersedePendingProposals(input.organizationId, taskId, input.userId);

    let proposal: Awaited<ReturnType<AgentProposalsService['create']>>;
    try {
      proposal = await this.proposals.create({
        organizationId: input.organizationId,
        userId: input.userId,
        provider: 'coding_agent',
        actionType: AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION,
        payload,
      });
    } catch (error) {
      if (!isUniqueViolation(error)) throw error;
      const existing = await this.findPendingProposal(input.organizationId, taskId);
      if (existing) return existing;
      throw error;
    }
    if (!proposal) {
      throw new BadRequestException('Failed to create implementation proposal');
    }

    // Existing autonomy categories do not cover coding-agent writes.
    // Always leave launch_implementation pending until a human approves.
    return {
      proposalId: proposal.id,
      status: proposal.status,
      autoApproved: false,
      actionType: AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION,
      provider,
      repoFullName: packed.repoFullName,
      branch: packed.baseBranch,
      taskId: packed.task.id,
    };
  }

  async ensureImplementationTaskId(input: {
    organizationId: string;
    userId: string;
    taskId?: string;
    title?: string;
    prompt?: string;
  }): Promise<string> {
    const existing = input.taskId?.trim();
    if (existing) return existing;

    const title = (input.title?.trim() || input.prompt?.trim() || '').slice(0, 200);
    if (!title) {
      throw new BadRequestException('Describe the work to implement.');
    }

    return this.createExternalTaskForImplementation({
      organizationId: input.organizationId,
      userId: input.userId,
      title,
      description: input.prompt?.trim(),
    });
  }

  private async createExternalTaskForImplementation(input: {
    organizationId: string;
    userId: string;
    title: string;
    description?: string;
  }): Promise<string> {
    const taskServiceUrl = this.config?.get('TASK_SERVICE_URL') ?? process.env.TASK_SERVICE_URL;
    const internalKey =
      this.config?.get('INTERNAL_SERVICE_KEY') ?? process.env.INTERNAL_SERVICE_KEY;
    if (!taskServiceUrl || !internalKey) {
      throw new BadRequestException('Task service is not configured');
    }

    const now = Date.now();
    const signedContext = signInternalContext(
      {
        userId: input.userId,
        organizationId: input.organizationId,
        requestId: `implement_create_${input.organizationId}_${input.userId}_${now}`,
        iat: now,
        exp: now + INTERNAL_CONTEXT_TTL_MS,
      },
      internalKey,
    );

    const response = await fetch(`${taskServiceUrl.replace(/\/+$/, '')}/external-tasks`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-internal-service-key': internalKey,
        'x-organization-id': input.organizationId,
        [INTERNAL_CONTEXT_HEADER]: signedContext,
      },
      body: JSON.stringify({
        providerType: 'COLLABUTE',
        title: input.title,
        description: input.description,
      }),
    });

    if (!response.ok) {
      const detail = await response.text();
      this.logger.error(`Implement task create failed: ${response.status} ${detail}`);
      throw new BadRequestException('Failed to create a task for this implementation');
    }

    const data = (await response.json()) as { task?: { id?: string } };
    const taskId = data.task?.id;
    if (!taskId) {
      throw new BadRequestException('Failed to create a task for this implementation');
    }
    return taskId;
  }

  async listForTask(organizationId: string, taskId: string): Promise<ImplementationListDto> {
    const items = await this.listRuns(organizationId, taskId);
    const pendingProposal = await this.findPendingProposal(organizationId, taskId);
    return { items, pendingProposal };
  }

  async listRuns(organizationId: string, taskId: string): Promise<ImplementationRunDto[]> {
    const rows = await this.drizzle.db
      .select()
      .from(implementationRuns)
      .where(
        and(
          eq(implementationRuns.organizationId, organizationId),
          eq(implementationRuns.taskId, taskId),
        ),
      )
      .orderBy(desc(implementationRuns.createdAt));

    return rows.map(toImplementationRunDto);
  }

  async getRun(organizationId: string, runId: string): Promise<ImplementationRunDto> {
    return toImplementationRunDto(await this.requireRun(organizationId, runId));
  }

  async requireRun(organizationId: string, runId: string): Promise<ImplementationRun> {
    return this.loadRun(organizationId, runId);
  }

  async cancelRun(input: {
    organizationId: string;
    userId: string;
    runId: string;
  }): Promise<ImplementationRunDto> {
    const run = await this.loadRun(input.organizationId, input.runId);
    const agent = codingAgentLabel(run.provider);
    // 409: the run's state rules out stopping it. Clients show these as-is.
    if (run.status === 'failed' || run.status === 'cancelled' || run.status === 'delivered') {
      throw new ConflictException('This run has already ended.');
    }
    if (run.status !== 'queued' && run.status !== 'running' && run.status !== 'awaiting_pr') {
      throw new ConflictException(`${agent} had already finished this run, so there was nothing to stop.`);
    }
    if (!run.externalRunId) {
      throw new ConflictException(
        `This run hasn't reached ${agent} yet. Try again in a moment.`,
      );
    }

    const apiKey = await this.decryptConnectionKey(input.organizationId, run.provider);
    let cancelled: boolean;
    try {
      cancelled = await this.adapters.get(run.provider).cancel(apiKey, run.externalRunId);
    } catch (error) {
      if (isRejectedKeyError(error)) {
        await markConnectionKeyRejected(this.drizzle, input.organizationId, run.provider);
        throw new BadRequestException(rejectedKeyMessage(run.provider));
      }
      const detail = error instanceof Error ? error.message : 'unknown error';
      // 424, not 502: the gateway hides 5xx messages, and this one is useful.
      throw new HttpException(
        { code: 'CODING_AGENT_ERROR', message: `${agent} couldn't stop the run: ${detail}` },
        HttpStatus.FAILED_DEPENDENCY,
      );
    }
    if (!cancelled) {
      throw new ConflictException(`${agent} had already finished this run, so there was nothing to stop.`);
    }

    const [updated] = await this.drizzle.db
      .update(implementationRuns)
      .set({ status: 'cancelled', error: null })
      .where(and(eq(implementationRuns.id, run.id), eq(implementationRuns.status, run.status)))
      .returning();

    if (!updated) {
      throw new ConflictException('Implementation status changed before cancellation completed');
    }

    return toImplementationRunDto(updated);
  }

  async findPendingProposal(
    organizationId: string,
    taskId: string,
  ): Promise<ImplementationProposalDto | null> {
    const taskIds = await this.expandTaskIds(organizationId, taskId);
    const taskIdMatch = or(
      ...taskIds.map((id) => sql`${agentWriteProposals.payload}->>'taskId' = ${id}`),
    );
    if (!taskIdMatch) return null;

    const [proposal] = await this.drizzle.db
      .select()
      .from(agentWriteProposals)
      .where(
        and(
          eq(agentWriteProposals.organizationId, organizationId),
          eq(agentWriteProposals.status, 'pending'),
          eq(agentWriteProposals.provider, 'coding_agent'),
          eq(agentWriteProposals.actionType, AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION),
          taskIdMatch,
        ),
      )
      .orderBy(desc(agentWriteProposals.createdAt))
      .limit(1);

    return proposal ? toPendingProposalDto(proposal) : null;
  }

  /**
   * An explicit new request replaces a pending proposal nobody approved.
   * Returning the stale one instead would silently drop the new repo,
   * branch, agent, or instructions.
   */
  async supersedePendingProposals(
    organizationId: string,
    taskId: string,
    userId: string,
  ): Promise<void> {
    const taskIds = await this.expandTaskIds(organizationId, taskId);
    const taskIdMatch = or(
      ...taskIds.map((id) => sql`${agentWriteProposals.payload}->>'taskId' = ${id}`),
    );
    if (!taskIdMatch) return;

    await this.drizzle.db
      .update(agentWriteProposals)
      .set({
        status: 'rejected',
        rejectedBy: userId,
        rejectedAt: new Date(),
        reason: 'Replaced by a newer implementation request',
      })
      .where(
        and(
          eq(agentWriteProposals.organizationId, organizationId),
          eq(agentWriteProposals.status, 'pending'),
          eq(agentWriteProposals.provider, 'coding_agent'),
          eq(agentWriteProposals.actionType, AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION),
          taskIdMatch,
        ),
      );
  }

  private async resolveFollowUpRun(
    organizationId: string,
    taskId: string,
    runId?: string,
  ): Promise<ImplementationRun> {
    const taskIds = await this.expandTaskIds(organizationId, taskId);

    if (runId) {
      const [run] = await this.drizzle.db
        .select()
        .from(implementationRuns)
        .where(
          and(
            eq(implementationRuns.id, runId),
            eq(implementationRuns.organizationId, organizationId),
            inArray(implementationRuns.taskId, taskIds),
          ),
        )
        .limit(1);
      if (!run) {
        throw new BadRequestException(`Implementation run ${runId} was not found for this task`);
      }
      if (!run.prUrl) {
        throw new BadRequestException('That implementation run has no pull request to follow up on');
      }
      return run;
    }

    const [run] = await this.drizzle.db
      .select()
      .from(implementationRuns)
      .where(
        and(
          eq(implementationRuns.organizationId, organizationId),
          inArray(implementationRuns.taskId, taskIds),
          isNotNull(implementationRuns.prUrl),
        ),
      )
      .orderBy(desc(implementationRuns.updatedAt))
      .limit(1);

    if (!run?.prUrl) {
      throw new BadRequestException(
        'No existing implementation PR to follow up on. Launch an implementation first.',
      );
    }

    return run;
  }

  private async expandTaskIds(organizationId: string, taskId: string): Promise<string[]> {
    const [external] = await this.drizzle.db
      .select({
        id: externalTasks.id,
        externalId: externalTasks.externalId,
        externalKey: externalTasks.externalKey,
      })
      .from(externalTasks)
      .where(
        and(
          eq(externalTasks.organizationId, organizationId),
          or(
            eq(externalTasks.id, taskId),
            eq(externalTasks.externalId, taskId),
            eq(externalTasks.externalKey, taskId),
          )!,
        ),
      )
      .limit(1);

    const ids = [taskId, external?.id, external?.externalId, external?.externalKey].filter(
      (value): value is string => Boolean(value),
    );
    return [...new Set(ids)];
  }

  private async resolveProvider(input: {
    organizationId: string;
    requested: CodingAgentProvider | null;
    allowed?: readonly CodingAgentProvider[];
  }): Promise<CodingAgentProvider> {
    const allowed = input.allowed;
    // The request, a follow-up's run, or the repo binding can name an agent
    // the caller only passed the "any agent" check for.
    if (input.requested) {
      if (allowed && !allowed.includes(input.requested)) {
        throw new ForbiddenException(
          `You do not have access to ${CODING_AGENT_LABELS[input.requested]}`,
        );
      }
      return input.requested;
    }

    const connections = await this.drizzle.db
      .select({
        provider: codingAgentConnections.provider,
        isDefault: codingAgentConnections.isDefault,
        validatedAt: codingAgentConnections.validatedAt,
        lastError: codingAgentConnections.lastError,
      })
      .from(codingAgentConnections)
      .where(eq(codingAgentConnections.organizationId, input.organizationId));

    const provider = pickDefaultCodingAgent(
      allowed
        ? connections.filter((connection) =>
            allowed.some((candidate) => candidate === connection.provider),
          )
        : connections,
    );
    if (!provider && allowed && connections.length > 0) {
      throw new ForbiddenException('You do not have access to any connected coding agent');
    }
    if (!provider) {
      throw new BadRequestException(
        `No coding-agent connection found. Connect ${CODING_AGENT_NAMES}, or pass \`provider\`.`,
      );
    }

    this.logger.debug(`Resolved implementation provider ${provider} for org`);
    return provider;
  }

  private async loadRun(organizationId: string, runId: string): Promise<ImplementationRun> {
    const [run] = await this.drizzle.db
      .select()
      .from(implementationRuns)
      .where(
        and(eq(implementationRuns.id, runId), eq(implementationRuns.organizationId, organizationId)),
      )
      .limit(1);

    if (!run) {
      throw new NotFoundException(`Implementation run ${runId} was not found`);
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
      throw new BadRequestException(
        `${codingAgentLabel(provider)} isn't connected. Connect it in Integrations.`,
      );
    }

    return this.tokenEncryption.decrypt(connection.encryptedApiKey);
  }
}

export function toImplementationRunDto(row: ImplementationRun): ImplementationRunDto {
  return {
    id: row.id,
    taskId: row.taskId,
    proposalId: row.proposalId,
    provider: row.provider,
    status: row.status,
    repoFullName: row.repoFullName,
    branch: row.branch,
    prUrl: row.prUrl,
    externalRunId: row.externalRunId,
    agentUrl: row.agentUrl,
    error: row.error,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function toPendingProposalDto(proposal: AgentWriteProposal): ImplementationProposalDto | null {
  const payload = proposal.payload;
  const taskId = typeof payload.taskId === 'string' ? payload.taskId.trim() : '';
  const repoFullName = typeof payload.repoFullName === 'string' ? payload.repoFullName.trim() : '';
  const branch = typeof payload.baseBranch === 'string' ? payload.baseBranch.trim() : '';
  const provider = isCodingAgentProvider(payload.provider) ? payload.provider : null;
  if (!taskId || !repoFullName || !branch || !provider) return null;

  return {
    proposalId: proposal.id,
    status: proposal.status,
    autoApproved: false,
    actionType: AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION,
    provider,
    repoFullName,
    branch,
    taskId,
  };
}
