import { BadRequestException, Body, Controller, Delete, Get, Param, Post } from '@nestjs/common';
import { z } from 'zod';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import {
  GATEWAY_ANALYTICS_EVENTS,
  trackGatewayEvent,
} from '@/intelligence/analytics/collabute-analytics';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { AGENT_TOKEN_SCOPES, AgentTokensService } from './agent-tokens.service';

const createAgentTokenSchema = z.object({
  name: z.string().trim().min(1).max(80),
  scopes: z.array(z.enum(AGENT_TOKEN_SCOPES)).min(1).optional(),
  expiresInDays: z.number().int().min(1).max(365).optional(),
});

@Controller('api/agent-tokens')
export class AgentTokensController {
  constructor(
    private readonly agentTokensService: AgentTokensService,
    private readonly analytics: PosthogAnalyticsService,
  ) {}

  @Get()
  async list(@CurrentUser() user: RequestUser) {
    return this.agentTokensService.listTokens(user.id, user.activeOrganizationId);
  }

  @Post()
  async create(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = createAgentTokenSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    const created = await this.agentTokensService.createToken(
      user.id,
      user.activeOrganizationId,
      parsed.data,
    );

    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.API_KEY_GENERATED,
      distinctId: user.id,
      organizationId: user.activeOrganizationId,
      properties: {
        tokenId: created.metadata.id,
        scopesCount: created.metadata.scopes.length,
        expiresAt: created.metadata.expiresAt.toISOString(),
      },
    });

    return created;
  }

  @Delete(':id')
  async revoke(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    await this.agentTokensService.revokeToken(id, user.id, user.activeOrganizationId);
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.API_KEY_REVOKED,
      distinctId: user.id,
      organizationId: user.activeOrganizationId,
      properties: {
        tokenId: id,
      },
    });
    return { success: true };
  }
}
