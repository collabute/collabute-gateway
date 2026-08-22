import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Param,
  Post,
  Query,
} from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import { AGENT_WRITE_PROPOSAL_ACTION } from '@/database/schema';
import {
  type IntegrationTypeValue,
  type RoleValue,
} from '@/identity/permissions/permissions.constants';
import { PermissionsService } from '@/identity/permissions/permissions.service';
import type { RequestUser } from '@/identity/session/types';
import { AgentProposalsService } from './agent-proposals.service';

const rejectBodySchema = z.object({
  reason: z.string().trim().max(2000).optional(),
});

@Controller('api/agent-proposals')
export class AgentProposalsController {
  constructor(
    private readonly proposalsService: AgentProposalsService,
    private readonly permissions: PermissionsService,
  ) {}

  @Get()
  async list(
    @CurrentUser() user: RequestUser,
    @Query('status') status?: string,
    @Query('provider') provider?: string,
    @Query('limit') limit?: string,
  ) {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    return this.proposalsService.listForOrganization({
      organizationId: user.activeOrganizationId,
      status,
      provider,
      limit: limit ? Number(limit) : undefined,
    });
  }

  @Post(':id/approve')
  async approve(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const proposal = await this.proposalsService.getForOrganization(
      id,
      user.activeOrganizationId,
    );
    await this.assertCanDecide(user, proposal.actionType, proposal.payload);

    return this.proposalsService.approve(id, user.activeOrganizationId, user.id);
  }

  @Post(':id/reject')
  async reject(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() body: unknown) {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const proposal = await this.proposalsService.getForOrganization(
      id,
      user.activeOrganizationId,
    );
    await this.assertCanDecide(user, proposal.actionType, proposal.payload);

    const parsed = rejectBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    return this.proposalsService.reject(id, user.activeOrganizationId, user.id, parsed.data.reason);
  }

  private async assertCanDecide(
    user: RequestUser,
    actionType: string,
    payload: unknown,
  ): Promise<void> {
    const role = (user.membership?.role ?? 'member') as RoleValue;
    if (actionType !== AGENT_WRITE_PROPOSAL_ACTION.LAUNCH_IMPLEMENTATION) {
      if (role !== 'admin' && role !== 'owner') {
        throw new ForbiddenException('Admin or owner role required');
      }
      return;
    }

    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const provider =
      payload && typeof payload === 'object' && !Array.isArray(payload)
        ? (payload as { provider?: unknown }).provider
        : undefined;
    const context = {
      userId: user.id,
      organizationId,
      role,
    };

    if (provider === 'cursor' || provider === 'tembo') {
      const allowed = await this.permissions.canUseIntegration(
        context,
        provider as IntegrationTypeValue,
      );
      if (!allowed) {
        throw new ForbiddenException(`You do not have access to ${provider}`);
      }
      return;
    }

    const cursor = await this.permissions.canUseIntegration(context, 'cursor');
    const tembo = await this.permissions.canUseIntegration(context, 'tembo');
    if (!cursor && !tembo) {
      throw new ForbiddenException('You do not have access to Cursor or Tembo');
    }
  }
}
