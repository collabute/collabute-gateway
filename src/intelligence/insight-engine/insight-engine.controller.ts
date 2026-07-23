import {
  Controller,
  Get,
  Headers,
  HttpStatus,
  Param,
  Post,
  Body,
  Query,
  Res,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';
import { resolveBriefingProfile } from '@/core/common/briefing-profiles';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import {
  GATEWAY_ANALYTICS_EVENTS,
  inferPatternEvents,
  trackGatewayEvent,
} from '@/intelligence/analytics/collabute-analytics';
import { RedisService } from '@/core/redis/redis.service';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { DecisionTrackerService } from './services/decision-tracker.service';
import { TopicIntelligenceService } from './services/topic-intelligence.service';
import { DigestGeneratorService } from './services/digest-generator.service';
import { TeamInsightsService } from './services/team-insights.service';
import { MemoryAnalyticsService } from './services/memory-analytics.service';
import { MorningBriefingService } from './services/morning-briefing.service';
import { ProactiveDeckService } from './services/proactive-deck.service';
import { BlockerEscalationService } from './services/blocker-escalation.service';
import type {
  DecisionLifecycleStatus,
  BlockerEscalationSlackDraftRequest,
} from './insight-engine.types';

const VALID_DECISION_STATUSES: DecisionLifecycleStatus[] = [
  'made',
  'task-created',
  'in-progress',
  'completed',
  'orphaned',
];
const PATTERN_ANALYTICS_DEDUPE_TTL_SECONDS = 36 * 60 * 60;

@Controller('api/insights')
export class InsightEngineController {
  private readonly logger = new Logger(InsightEngineController.name);

  constructor(
    private readonly decisionTracker: DecisionTrackerService,
    private readonly topicIntelligence: TopicIntelligenceService,
    private readonly digestGenerator: DigestGeneratorService,
    private readonly teamInsights: TeamInsightsService,
    private readonly memoryAnalytics: MemoryAnalyticsService,
    private readonly morningBriefing: MorningBriefingService,
    private readonly proactiveDeck: ProactiveDeckService,
    private readonly blockerEscalation: BlockerEscalationService,
    private readonly redis: RedisService,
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
      status: status as DecisionLifecycleStatus | undefined,
    });
    this.trackInsightDisplayed(user.id, organizationId, 'decisions', {
      status,
      total: decisions.length,
    });
    return decisions;
  }

  @Get('decisions/:id/timeline')
  async getDecisionTimeline(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = this.requireOrg(user);
    const timeline = await this.decisionTracker.getTimeline(id, organizationId);
    if (!timeline) throw new NotFoundException('Decision not found');
    this.trackInsightDisplayed(user.id, organizationId, 'decision_timeline', {
      decisionId: id,
      events: timeline.events.length,
    });
    return timeline;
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

  // --- Personal Digest ---

  @Get('digest')
  async getPersonalDigest(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 7);
    const digest = await this.digestGenerator.generatePersonalDigest(user.id, organizationId, daysBack);
    this.trackInsightDisplayed(user.id, organizationId, 'digest', {
      daysBack,
      hasDigest: Boolean(digest),
      meetings: digest?.meetings.total ?? 0,
    });
    await this.trackPatternEvents({
      events: inferPatternEvents({ digest }),
      organizationId,
      userId: user.id,
      daysBack,
      surface: 'digest',
    });
    return digest;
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

  @Post('blocker-escalation/prepare')
  async prepareBlockerEscalation(
    @CurrentUser() user: RequestUser,
    @Body() body: unknown,
  ) {
    const organizationId = this.requireOrg(user);
    return this.blockerEscalation.prepare({
      userId: user.id,
      userEmail: user.email,
      userName: user.name,
      organizationId,
      organizationName: user.organizationName,
      jobTitle: user.jobTitle,
      membershipRole: user.membership?.role,
      body,
    });
  }

  @Post('blocker-escalation/:sessionId/slack-draft')
  async createBlockerEscalationSlackDraft(
    @CurrentUser() user: RequestUser,
    @Param('sessionId') sessionId: string,
    @Body() body: BlockerEscalationSlackDraftRequest,
  ) {
    const organizationId = this.requireOrg(user);
    return this.blockerEscalation.createSlackDraft({
      userId: user.id,
      organizationId,
      sessionId,
      body,
    });
  }

  // --- Team Insights (admin) ---

  @Get('team')
  async getTeamInsights(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 7);
    const insights = await this.teamInsights.getTeamInsights(organizationId, daysBack);
    this.trackInsightDisplayed(user.id, organizationId, 'team', {
      daysBack,
      hasTeamInsights: Boolean(insights),
      totalMeetings: insights?.meetingEfficiency.totalMeetings ?? 0,
    });
    await this.trackPatternEvents({
      events: inferPatternEvents({ teamInsights: insights }),
      organizationId,
      userId: user.id,
      daysBack,
      surface: 'team',
    });
    return insights;
  }

  // --- Memory Analytics ---

  @Get('memory')
  async getMemoryDashboard(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 30);
    const dashboard = await this.memoryAnalytics.getMemoryDashboard(organizationId, daysBack);
    this.trackInsightDisplayed(user.id, organizationId, 'memory_dashboard', {
      daysBack,
      hasDashboard: Boolean(dashboard),
    });
    return dashboard;
  }

  @Get('memory/profile')
  async getMemoryProfile(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrg(user);
    const profile = await this.memoryAnalytics.getOrgMemoryProfile(organizationId);
    this.trackInsightDisplayed(user.id, organizationId, 'memory_profile');
    return profile;
  }

  @Get('memory/health')
  async getMemoryHealth(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrg(user);
    const health = await this.memoryAnalytics.getMemoryHealth(organizationId);
    this.trackInsightDisplayed(user.id, organizationId, 'memory_health');
    return health;
  }

  @Get('memory/feedback')
  async getMemoryFeedback(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 30);
    const feedback = await this.memoryAnalytics.getFeedbackStats(organizationId, daysBack);
    this.trackInsightDisplayed(user.id, organizationId, 'memory_feedback', {
      daysBack,
    });
    return feedback;
  }

  @Get('memory/drift')
  async getMemoryDrift(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 30);
    const drift = await this.memoryAnalytics.getPreferenceDrift(organizationId, daysBack);
    this.trackInsightDisplayed(user.id, organizationId, 'memory_drift', {
      daysBack,
      total: drift.length,
    });
    return drift;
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

  private async trackPatternEvents(input: {
    events: ReturnType<typeof inferPatternEvents>;
    organizationId: string;
    userId: string;
    daysBack: number;
    surface: 'digest' | 'team';
  }): Promise<void> {
    for (const event of input.events) {
      const shouldTrack = await this.shouldTrackPatternEvent({
        event,
        organizationId: input.organizationId,
        userId: input.userId,
        daysBack: input.daysBack,
        surface: input.surface,
      });

      if (!shouldTrack) {
        continue;
      }

      trackGatewayEvent(this.analytics, {
        event,
        distinctId:
          input.surface === 'team' ? `org:${input.organizationId}` : input.userId,
        organizationId: input.organizationId,
        properties: {
          surface: input.surface,
          daysBack: input.daysBack,
        },
      });
    }
  }

  private async shouldTrackPatternEvent(input: {
    event: ReturnType<typeof inferPatternEvents>[number];
    organizationId: string;
    userId: string;
    daysBack: number;
    surface: 'digest' | 'team';
  }): Promise<boolean> {
    if (!this.redis.isAvailable()) {
      return true;
    }

    const key = this.getPatternAnalyticsKey(input);

    try {
      const existing = await this.redis.get(key);
      if (existing) {
        return false;
      }

      await this.redis.set(key, '1', PATTERN_ANALYTICS_DEDUPE_TTL_SECONDS);
      return true;
    } catch {
      this.logger.warn(
        `Failed to dedupe pattern analytics for ${input.event}; emitting event anyway`,
      );
      return true;
    }
  }

  private getPatternAnalyticsKey(input: {
    event: ReturnType<typeof inferPatternEvents>[number];
    organizationId: string;
    userId: string;
    daysBack: number;
    surface: 'digest' | 'team';
  }): string {
    const scopeKey =
      input.surface === 'team'
        ? `org:${input.organizationId}`
        : `org:${input.organizationId}:user:${input.userId}`;
    const windowEnd = new Date().toISOString().slice(0, 10);
    const windowStart = new Date(
      Date.now() - Math.max(input.daysBack - 1, 0) * 24 * 60 * 60 * 1000,
    )
      .toISOString()
      .slice(0, 10);

    return `analytics:insights:patterns:${scopeKey}:${input.event}:${windowStart}:${windowEnd}`;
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
