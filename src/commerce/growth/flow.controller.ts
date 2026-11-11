import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  HttpException,
  HttpStatus,
  Patch,
  Post,
  Query,
  Res,
} from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { recordFlowWordsSchema } from './flow-activation';
import { FlowActivationService } from './flow-activation.service';
import { FlowInsightsService } from './flow-insights.service';

export const flowPreferencesSchema = z.object({ flowLeaderboardHidden: z.boolean() });
export const leaderboardPeriodSchema = z.enum(['week', 'all']).default('week');

/** Signed-in only (global auth guard). The desktop reports each Flow take's word count. */
@Controller('api/flow')
export class FlowController {
  constructor(
    private readonly flowActivation: FlowActivationService,
    private readonly flowInsights: FlowInsightsService,
  ) {}

  @Get('progress')
  @Header('Cache-Control', 'no-store')
  progress(@CurrentUser() user: RequestUser) {
    return this.flowActivation.getProgress(user.id);
  }

  @Post('words')
  @Header('Cache-Control', 'no-store')
  async record(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
    @Res({ passthrough: true }) response: Response,
  ) {
    const parsed = recordFlowWordsSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    const limit = await this.flowActivation.consumeReportRateLimit(user.id);
    if (!limit.allowed) {
      response.setHeader('Retry-After', String(limit.retryAfterSeconds));
      throw new HttpException(
        { code: 'FLOW_REPORT_RATE_LIMITED', message: 'Too many Flow reports.' },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return this.flowActivation.recordWords(user.id, parsed.data);
  }

  @Get('insights')
  @Header('Cache-Control', 'private, no-store')
  insights(@CurrentUser() user: RequestUser) {
    return this.flowInsights.getInsights(user.id);
  }

  @Get('leaderboard')
  @Header('Cache-Control', 'private, no-store')
  leaderboard(@CurrentUser() user: RequestUser, @Query('period') period?: string) {
    const parsed = leaderboardPeriodSchema.safeParse(period || undefined);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    return this.flowInsights.getLeaderboard(user, parsed.data);
  }

  @Get('preferences')
  @Header('Cache-Control', 'no-store')
  preferences(@CurrentUser() user: RequestUser) {
    return this.flowInsights.getPreferences(user.id);
  }

  @Patch('preferences')
  @Header('Cache-Control', 'no-store')
  updatePreferences(@CurrentUser() user: RequestUser, @Body() body: unknown) {
    const parsed = flowPreferencesSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    return this.flowInsights.setPreferences(user.id, parsed.data.flowLeaderboardHidden);
  }
}
