import { Controller, Get, Put, Param, Body, BadRequestException } from '@nestjs/common';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { AgentPreferencesService } from './agent-preferences.service';
import { z } from 'zod';
import {
  AGENT_CATEGORIES,
  AI_BEHAVIOR_PROACTIVITY_LEVELS,
  AI_BEHAVIOR_RESPONSE_STYLES,
} from '@/database/schema';

const updatePreferenceSchema = z.object({
  autonomyLevel: z.number().int().min(0).max(2).optional(),
  enabled: z.boolean().optional(),
});

const updateBehaviorPreferencesSchema = z.object({
  proactivityLevel: z.enum(AI_BEHAVIOR_PROACTIVITY_LEVELS).optional(),
  responseStyle: z.enum(AI_BEHAVIOR_RESPONSE_STYLES).optional(),
  focusDomains: z.array(z.enum(AGENT_CATEGORIES)).optional(),
});

@Controller('api/agent-preferences')
export class AgentPreferencesController {
  constructor(private readonly agentPreferencesService: AgentPreferencesService) {}

  @Get()
  async listPreferences(@CurrentUser() user: RequestUser) {
    return this.agentPreferencesService.listPreferences(user.id);
  }

  @Get('behavior')
  async getBehaviorPreferences(@CurrentUser() user: RequestUser) {
    return this.agentPreferencesService.getBehaviorPreferences(user.id);
  }

  @Put('behavior')
  async updateBehaviorPreferences(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = updateBehaviorPreferencesSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    return this.agentPreferencesService.updateBehaviorPreferences(user.id, parsed.data);
  }

  @Put(':category')
  async updatePreference(
    @CurrentUser() user: RequestUser,
    @Param('category') category: string,
    @Body() body: unknown,
  ) {
    const parsed = updatePreferenceSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.errors);
    }

    return this.agentPreferencesService.updatePreference(user.id, category, parsed.data);
  }
}
