import {
  Controller,
  Get,
  Headers,
  HttpStatus,
  Query,
  Res,
  ForbiddenException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { resolveBriefingProfile } from '@/core/common/briefing-profiles';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import {
  GATEWAY_ANALYTICS_EVENTS,
  trackGatewayEvent,
} from '@/intelligence/analytics/collabute-analytics';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { DecisionTrackerService } from './services/decision-tracker.service';
import { TopicIntelligenceService } from './services/topic-intelligence.service';
import { MorningBriefingService } from './services/morning-briefing.service';
import { ProactiveDeckService } from './services/proactive-deck.service';
import type { DecisionLifecycleStatus } from './insight-engine.types';

const VALID_DECISION_STATUSES: DecisionLifecycleStatus[] = [
  'made',
  'task-created',
  'in-progress',
  'completed',
  'orphaned',
];

@Controller('api/insights')
export class InsightEngineController {
  private readonly logger = new Logger(InsightEngineController.name);

  constructor(
    private readonly decisionTracker: DecisionTrackerService,
    private readonly topicIntelligence: TopicIntelligenceService,
    private readonly morningBriefing: MorningBriefingService,
    private readonly proactiveDeck: ProactiveDeckService,
    private readonly analytics: PosthogAnalyticsService,
  ) {}

  // --- Decision Tracker ---

  @Get('decisions')
  async listDecisions(@CurrentUser() user: RequestUser, @Query('status') status?: string) {
    const organizationId = this.requireOrg(user);

    if (status && !VALID_DECISION_STATUSES.includes(status as DecisionLifecycleStatus)) {
      throw new BadRequestException(
        `Invalid status. Must be one of: ${VALID_DECISION_STATUSES.join(', ')}`,
      );
    }

    const decisions = await this.decisionTracker.listDecisions(organizationId, {
      userId: user.id,
      status: status as DecisionLifecycleStatus | undefined,
    });
    this.trackInsightDisplayed(user.id, organizationId, 'decisions', {
      status,
      total: decisions.length,
    });
    return decisions;
  }

  // --- Topic Intelligence ---

  @Get('topics')
  async getTopicClusters(
    @CurrentUser() user: RequestUser,
    @Query('scope') scope?: 'personal' | 'team',
    @Query('days') days?: string,
  ) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 30);
    const userId = scope === 'personal' ? user.id : undefined;
    const topics = await this.topicIntelligence.getTopicClusters(organizationId, { userId, daysBack });
    this.trackInsightDisplayed(user.id, organizationId, 'topics', {
      scope: scope ?? 'team',
      daysBack,
      total: topics.length,
    });
    return topics;
  }

  @Get('morning-briefing')
  async getMorningBriefing(
    @CurrentUser() user: RequestUser,
    @Headers('x-collabute-timezone') timezone?: string,
    @Headers('x-collabute-ui-layout') uiLayout?: string,
  ) {
    const organizationId = this.requireOrg(user);
    const profile = resolveBriefingProfile({
      jobTitle: user.jobTitle,
      membershipRole: user.membership?.role,
    });
    if (profile !== 'pm') {
      throw new ForbiddenException('PM role required');
    }

    if (timezone) {
      this.persistUserTimezone(user.id, timezone);
    }

    const briefing = await this.morningBriefing.getMorningBriefing({
      userId: user.id,
      organizationId,
      timezone,
      uiLayout,
    });

    this.trackInsightDisplayed(user.id, organizationId, 'morning_briefing', {
      freshness: briefing.freshness,
      actions: briefing.actions.length,
      activeBlockerCount: briefing.activeBlockerCount,
      hasPendingDecision: Boolean(briefing.pendingDecision),
    });

    return briefing;
  }

  @Get('daily-briefing')
  async getDailyBriefing(
    @CurrentUser() user: RequestUser,
    @Headers('x-collabute-timezone') timezone: string | undefined,
    @Headers('x-collabute-ui-layout') uiLayout: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const organizationId = this.requireOrg(user);
    const profile = resolveBriefingProfile({
      jobTitle: user.jobTitle,
      membershipRole: user.membership?.role,
    });

    if (!profile) {
      response.status(HttpStatus.NO_CONTENT);
      return undefined;
    }

    if (timezone) {
      this.persistUserTimezone(user.id, timezone);
    }

    const briefing = await this.morningBriefing.getDailyBriefing({
      userId: user.id,
      organizationId,
      profile,
      timezone,
      uiLayout,
    });

    this.trackInsightDisplayed(user.id, organizationId, 'daily_briefing', {
      profile,
      freshness: briefing.freshness,
      actions: briefing.actions.length,
      activeBlockerCount: briefing.activeBlockerCount,
      hasPendingDecision: Boolean(briefing.pendingDecision),
    });

    return briefing;
  }

  @Get('proactive-deck')
  async getProactiveDeck(
    @CurrentUser() user: RequestUser,
    @Headers('x-collabute-timezone') timezone: string | undefined,
    @Headers('x-collabute-ui-layout') uiLayout: string | undefined,
    @Query('refreshReason') refreshReason: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const organizationId = this.requireOrg(user);
    const profile = resolveBriefingProfile({
      jobTitle: user.jobTitle,
      membershipRole: user.membership?.role,
    });

    if (!profile) {
      response.status(HttpStatus.NO_CONTENT);
      return undefined;
    }

    if (timezone) {
      this.persistUserTimezone(user.id, timezone);
    }

    const deck = await this.proactiveDeck.getProactiveDeck({
      userId: user.id,
      organizationId,
      profile,
      timezone,
      uiLayout,
      refreshReason: refreshReason === 'calendar_check' ? 'calendar_check' : null,
    });

    this.trackInsightDisplayed(user.id, organizationId, 'proactive_deck', {
      profile,
      slot: deck.slot,
      freshness: deck.freshness,
      featuredCard: Boolean(deck.featuredCard),
      cards: deck.cards.length,
    });

    return deck;
  }

  private persistUserTimezone(userId: string, timezone: string): void {
    void Promise.resolve()
      .then(() => this.morningBriefing.updateUserTimezone({ userId, timezone }))
      .catch((error) => {
        this.logger.warn(
          `Failed to persist user timezone: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
  }

  private trackInsightDisplayed(
    userId: string,
    organizationId: string,
    surface: string,
    properties?: Record<string, unknown>,
  ): void {
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.INSIGHT_DISPLAYED,
      distinctId: userId,
      organizationId,
      properties: {
        surface,
        ...properties,
      },
    });
  }

  private requireOrg(user: RequestUser): string {
    if (!user.activeOrganizationId) {
      throw new ForbiddenException('Organization required');
    }
    return user.activeOrganizationId;
  }

  private clampDays(days: string | undefined, defaultValue: number): number {
    const parsed = days ? parseInt(days, 10) : NaN;
    if (isNaN(parsed)) return defaultValue;
    return Math.min(Math.max(parsed, 1), 365);
  }
}
