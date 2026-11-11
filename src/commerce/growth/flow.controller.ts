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
import { Readable } from 'node:stream';
import { z } from 'zod';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { recordFlowWordsSchema } from './flow-activation';
import { FlowActivationService } from './flow-activation.service';
import { FlowInsightsService } from './flow-insights.service';
import { teamUsageCsvQuerySchema, teamUsageQuerySchema } from './flow-team-usage';
import { FlowTeamUsageService } from './flow-team-usage.service';

export const flowPreferencesSchema = z.object({ flowLeaderboardHidden: z.boolean() });
export const leaderboardPeriodSchema = z.enum(['week', 'all']).default('week');

/** Signed-in only (global auth guard). The desktop reports each Flow take's word count. */
@Controller('api/flow')
export class FlowController {
  constructor(
    private readonly flowActivation: FlowActivationService,
    private readonly flowInsights: FlowInsightsService,
    private readonly flowTeamUsage: FlowTeamUsageService,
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

  /** Owners and admins of the caller's org (403 otherwise). */
  @Get('team-usage')
  @Header('Cache-Control', 'private, no-store')
  teamUsage(@CurrentUser() user: RequestUser, @Query() query: Record<string, unknown>) {
    const parsed = teamUsageQuerySchema.safeParse({ range: query.range || undefined, app: query.app || undefined });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    return this.flowTeamUsage.getTeamUsage(user, parsed.data.range, parsed.data.app);
  }

  @Get('team-usage.csv')
  async teamUsageCsv(
    @CurrentUser() user: RequestUser,
    @Query() query: Record<string, unknown>,
    @Res() response: Response,
  ) {
    const parsed = teamUsageCsvQuerySchema.safeParse({
      range: query.range || undefined,
      app: query.app || undefined,
      columns: query.columns || undefined,
    });
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.issues);
    }
    const { range, columns, app } = parsed.data;
    const csv = await this.flowTeamUsage.exportCsv(user, range, columns, app);
    response.setHeader('Content-Type', 'text/csv; charset=utf-8');
    response.setHeader('Content-Disposition', `attachment; filename="${csv.filename}"`);
    response.setHeader('Cache-Control', 'private, no-store');
    if (csv.truncated) response.setHeader('X-Flow-Csv-Truncated', 'true');
    Readable.from(csv.chunks)
      .on('error', (error) => response.destroy(error))
      .pipe(response);
  }

  @Get('preferences')
  @Header('Cache-Control', 'no-store')
  preferences(@CurrentUser() user: RequestUser) {
    return this.flowInsights.getPreferences(user.id);
  }

  /**
   * `flowLeaderboardHidden` hides you from the team leaderboard. Org owners' and admins'
   * usage report (`team-usage`) still includes you.
   */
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
