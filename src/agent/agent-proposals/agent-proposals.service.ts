import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { agentWriteProposals } from '@/database/schema';
import type { McpAuthContext } from '@/agent/mcp/mcp.types';

export interface CreateAgentProposalInput {
  provider: 'memory' | 'linear' | 'slack' | 'vercel' | 'integration';
  actionType: string;
  payload: Record<string, unknown>;
}

@Injectable()
export class AgentProposalsService {
  constructor(private readonly drizzle: DrizzleService) {}

  async createFromMcp(auth: McpAuthContext, input: CreateAgentProposalInput) {
    const [proposal] = await this.drizzle.db
      .insert(agentWriteProposals)
      .values({
        organizationId: auth.organizationId,
        userId: auth.userId,
        provider: input.provider,
        actionType: input.actionType,
        payload: input.payload,
        status: 'pending',
      })
      .returning();

    return proposal;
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
    if (options.provider) whereClauses.push(eq(agentWriteProposals.provider, options.provider));

    return this.drizzle.db
      .select()
      .from(agentWriteProposals)
      .where(and(...whereClauses))
      .orderBy(desc(agentWriteProposals.createdAt))
      .limit(limit);
  }

  async approve(id: string, organizationId: string, approverUserId: string) {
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
        status: 'approved',
        approvedBy: approverUserId,
        approvedAt: new Date(),
      })
      .where(eq(agentWriteProposals.id, id))
      .returning();

    return updated;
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
