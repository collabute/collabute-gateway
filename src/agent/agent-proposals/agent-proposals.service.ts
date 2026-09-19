import { BadRequestException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  AGENT_WRITE_PROPOSAL_ACTION,
  AGENT_WRITE_PROPOSAL_PROVIDERS,
  agentWriteProposals,
  implementationRuns,
  type AgentWriteProposalProvider,
} from '@/database/schema';
import type { McpAuthContext } from '@/agent/mcp/mcp.types';
import { InngestService } from '@/jobs/inngest/inngest.service';

export interface CreateAgentProposalInput {
  provider: AgentWriteProposalProvider;
  actionType: string;
  payload: Record<string, unknown>;
}

@Injectable()
export class AgentProposalsService {
  private readonly logger = new Logger(AgentProposalsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly inngest: InngestService,
  ) {}

  async create(input: CreateAgentProposalInput & { organizationId: string; userId: string }) {
    const [proposal] = await this.drizzle.db
      .insert(agentWriteProposals)
      .values({
        organizationId: input.organizationId,
        userId: input.userId,
        provider: input.provider,
        actionType: input.actionType,
        payload: input.payload,
        status: 'pending',
      })
      .returning();

    return proposal;
  }

  async createFromMcp(auth: McpAuthContext, input: CreateAgentProposalInput) {
    return this.create({
      ...input,
      organizationId: auth.organizationId,
      userId: auth.userId,
    });
  }

  async listForOrganization(options: {
    organizationId: string;
    status?: string;
    provider?: string;
    limit?: number;
  }) {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const whereClauses = [eq(agentWriteProposals.organizationId, options.organizationId)];
    if (options.status) whereClauses.push(eq(agentWriteProposals.status, options.status));
    const provider = AGENT_WRITE_PROPOSAL_PROVIDERS.find((value) => value === options.provider);
    if (provider) whereClauses.push(eq(agentWriteProposals.provider, provider));

    return this.drizzle.db
      .select()
      .from(agentWriteProposals)
      .where(and(...whereClauses))
      .orderBy(desc(agentWriteProposals.createdAt))
      .limit(limit);
  }

  async getForOrganization(id: string, organizationId: string) {
    const [existing] = await this.drizzle.db
      .select()
      .from(agentWriteProposals)
      .where(
        and(eq(agentWriteProposals.id, id), eq(agentWriteProposals.organizationId, organizationId)),
      )
      .limit(1);

    if (!existing) throw new NotFoundException(`Proposal ${id} was not found`);
    return existing;
  }

  async approve(id: string, organizationId: string, approverUserId: string) {
    const [existing] = await this.drizzle.db
      .select({
        id: agentWriteProposals.id,
        status: agentWriteProposals.status,
        actionType: agentWriteProposals.actionType,
        payload: agentWriteProposals.payload,
      })
      .from(agentWriteProposals)
      .where(
        and(eq(agentWriteProposals.id, id), eq(agentWriteProposals.organizationId, organizationId)),
      )
      .limit(1);

    if (!existing) throw new NotFoundException(`Proposal ${id} not found`);
    if (existing.status !== 'pending') {
      throw new BadRequestException(`Proposal ${id} is already ${existing.status}`);
    }

    if (existing.actionType === AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION) {
      await this.assertImplementationCanLaunch(organizationId, existing.payload);
    }

    const [updated] = await this.drizzle.db
      .update(agentWriteProposals)
      .set({
        status: 'approved',
        approvedBy: approverUserId,
        approvedAt: new Date(),
      })
      .where(eq(agentWriteProposals.id, id))
      .returning();

    if (updated?.actionType === AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION) {
      try {
        await this.inngest.emitImplementationLaunchRequested({
          proposalId: updated.id,
          organizationId: organizationId,
        });
      } catch (error) {
        await this.drizzle.db
          .update(agentWriteProposals)
          .set({
            status: 'pending',
            approvedBy: null,
            approvedAt: null,
          })
          .where(
            and(
              eq(agentWriteProposals.id, id),
              eq(agentWriteProposals.organizationId, organizationId),
              eq(agentWriteProposals.status, 'approved'),
            ),
          );
        const reason = error instanceof Error ? error.message : 'unknown inngest error';
        this.logger.error(
          `Approved launch_implementation ${updated.id} but failed to enqueue worker: ${reason}`,
        );
        throw new BadRequestException(
          'The implementation worker could not be queued. Please try approving again.',
        );
      }
    }

    return updated;
  }

  private async assertImplementationCanLaunch(
    organizationId: string,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const taskId = typeof payload.taskId === 'string' ? payload.taskId.trim() : '';
    const sessionAgentId =
      typeof payload.sessionAgentId === 'string' ? payload.sessionAgentId.trim() : '';
    if (!taskId) return;

    const deliveredTask = and(
      eq(implementationRuns.taskId, taskId),
      eq(implementationRuns.status, 'delivered'),
    )!;
    const blockingStatus = sessionAgentId
      ? or(
          deliveredTask,
          and(
            eq(implementationRuns.externalRunId, sessionAgentId),
            inArray(implementationRuns.status, ['queued', 'running', 'awaiting_pr']),
          ),
        )!
      : deliveredTask;

    const [blockingRun] = await this.drizzle.db
      .select({
        status: implementationRuns.status,
        taskId: implementationRuns.taskId,
        externalRunId: implementationRuns.externalRunId,
      })
      .from(implementationRuns)
      .where(
        and(
          eq(implementationRuns.organizationId, organizationId),
          blockingStatus,
        ),
      )
      .limit(1);

    if (blockingRun?.status === 'delivered') {
      throw new BadRequestException('This implementation has already been accepted');
    }
    if (blockingRun) {
      throw new BadRequestException(
        'Wait for the active coding-agent run to finish before approving this follow-up',
      );
    }
  }

  async reject(id: string, organizationId: string, rejectorUserId: string, reason?: string) {
    const [existing] = await this.drizzle.db
      .select({ id: agentWriteProposals.id, status: agentWriteProposals.status })
      .from(agentWriteProposals)
      .where(
        and(eq(agentWriteProposals.id, id), eq(agentWriteProposals.organizationId, organizationId)),
      )
      .limit(1);

    if (!existing) throw new NotFoundException(`Proposal ${id} not found`);
    if (existing.status !== 'pending') {
      throw new BadRequestException(`Proposal ${id} is already ${existing.status}`);
    }

    const [updated] = await this.drizzle.db
      .update(agentWriteProposals)
      .set({
        status: 'rejected',
        rejectedBy: rejectorUserId,
        rejectedAt: new Date(),
        reason: reason?.trim() || null,
      })
      .where(eq(agentWriteProposals.id, id))
      .returning();

    return updated;
  }
}
