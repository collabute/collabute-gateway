import { BadRequestException, Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { RequireAdmin } from '@/common/decorators/require-admin.decorator';
import type { RequestUser } from '@/session/types';
import { AgentProposalsService } from './agent-proposals.service';

const rejectBodySchema = z.object({
  reason: z.string().trim().max(2000).optional(),
});

@Controller('api/agent-proposals')
export class AgentProposalsController {
  constructor(private readonly proposalsService: AgentProposalsService) {}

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
  @RequireAdmin()
  async approve(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    return this.proposalsService.approve(id, user.activeOrganizationId, user.id);
  }

  @Post(':id/reject')
  @RequireAdmin()
  async reject(@CurrentUser() user: RequestUser, @Param('id') id: string, @Body() body: unknown) {
    if (!user.activeOrganizationId) {
      throw new BadRequestException('User must belong to an organization');
    }

    const parsed = rejectBodySchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    return this.proposalsService.reject(
      id,
      user.activeOrganizationId,
      user.id,
      parsed.data.reason,
    );
  }
}

