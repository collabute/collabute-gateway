import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { AgentProposalsService } from '@/agent/agent-proposals/agent-proposals.service';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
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
import { ContextPackagerService } from './context-packager.service';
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
    private readonly config?: ConfigService,
  ) {}

  async createProposal(
    input: CreateImplementationBody & { organizationId: string; userId: string },
  ): Promise<ImplementationProposalDto> {
    const taskId = await this.ensureImplementationTaskId(input);
    const followUpRun = input.followUp
      ? await this.resolveFollowUpRun(input.organizationId, taskId, input.runId)
      : null;

    const packed = await this.packager.pack({
      organizationId: input.organizationId,
      userId: input.userId,
      taskId,
      repo: input.repo ?? followUpRun?.repoFullName,
      branch: input.branch ?? followUpRun?.branch ?? undefined,
      provider: input.provider ?? followUpRun?.provider,
      prUrl: followUpRun?.prUrl,
    });

    const provider = await this.resolveProvider({
      organizationId: input.organizationId,
      requested: packed.preferredProvider,
    });

    const payload = {
      taskId: packed.task.id,
      provider,
      repoFullName: packed.repoFullName,
      baseBranch: packed.baseBranch,
      prompt: packed.prompt,
      issueUrl: packed.task.externalUrl,
      meetingId: packed.task.meetingId,
      prUrl: followUpRun?.prUrl ?? null,
      followUp: Boolean(followUpRun),
    } satisfies LaunchImplementationPayload;

    const proposal = await this.proposals.create({
      organizationId: input.organizationId,
      userId: input.userId,
      provider: 'coding_agent',
      actionType: AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION,
      payload,
    });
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

    return rows.map((row) => ({
      id: row.id,
      taskId: row.taskId,
      proposalId: row.proposalId,
      provider: row.provider,
      status: row.status,
      repoFullName: row.repoFullName,
      branch: row.branch,
      prUrl: row.prUrl,
      externalRunId: row.externalRunId,
      error: row.error,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    }));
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
  }): Promise<CodingAgentProvider> {
    if (input.requested) return input.requested;

    const connections = await this.drizzle.db
      .select({
        provider: codingAgentConnections.provider,
        isDefault: codingAgentConnections.isDefault,
      })
      .from(codingAgentConnections)
      .where(eq(codingAgentConnections.organizationId, input.organizationId));

    const defaultConnection = connections.find((connection) => connection.isDefault);
    const fallback = defaultConnection ?? connections[0];
    if (!fallback) {
      throw new BadRequestException(
        'No coding-agent connection found. Connect Cursor or Tembo, or pass `provider`.',
      );
    }

    this.logger.debug(`Resolved implementation provider ${fallback.provider} for org`);
    return fallback.provider;
  }
}

function toPendingProposalDto(proposal: AgentWriteProposal): ImplementationProposalDto | null {
  const payload = proposal.payload;
  const taskId = typeof payload.taskId === 'string' ? payload.taskId.trim() : '';
  const repoFullName = typeof payload.repoFullName === 'string' ? payload.repoFullName.trim() : '';
  const branch = typeof payload.baseBranch === 'string' ? payload.baseBranch.trim() : '';
  const provider = payload.provider === 'tembo' || payload.provider === 'cursor' ? payload.provider : null;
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
