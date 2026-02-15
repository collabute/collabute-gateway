import { Controller, Get, Put, Param, Body, BadRequestException } from '@nestjs/common';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { RequestUser } from '@/session/types';
import { AgentPreferencesService } from './agent-preferences.service';
import { z } from 'zod';

const updatePreferenceSchema = z.object({
  autonomyLevel: z.number().int().min(0).max(2).optional(),
  enabled: z.boolean().optional(),
});

@Controller('api/agent-preferences')
export class AgentPreferencesController {
  constructor(private readonly agentPreferencesService: AgentPreferencesService) {}

  @Get()
  async listPreferences(@CurrentUser() user: RequestUser) {
    return this.agentPreferencesService.listPreferences(user.id);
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
