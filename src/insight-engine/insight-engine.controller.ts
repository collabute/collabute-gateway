import {
  Controller,
  Get,
  Param,
  Query,
  ForbiddenException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { RequestUser } from '@/session/types';
import { DecisionTrackerService } from './services/decision-tracker.service';
import { TopicIntelligenceService } from './services/topic-intelligence.service';
import { DigestGeneratorService } from './services/digest-generator.service';
import { TeamInsightsService } from './services/team-insights.service';
import { MemoryAnalyticsService } from './services/memory-analytics.service';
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
  constructor(
    private readonly decisionTracker: DecisionTrackerService,
    private readonly topicIntelligence: TopicIntelligenceService,
    private readonly digestGenerator: DigestGeneratorService,
    private readonly teamInsights: TeamInsightsService,
    private readonly memoryAnalytics: MemoryAnalyticsService,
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

    return this.decisionTracker.listDecisions(organizationId, {
      status: status as DecisionLifecycleStatus | undefined,
    });
  }

  @Get('decisions/:id/timeline')
  async getDecisionTimeline(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = this.requireOrg(user);
    const timeline = await this.decisionTracker.getTimeline(id, organizationId);
    if (!timeline) throw new NotFoundException('Decision not found');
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
    return this.topicIntelligence.getTopicClusters(organizationId, { userId, daysBack });
  }

  // --- Personal Digest ---

  @Get('digest')
  async getPersonalDigest(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 7);
    return this.digestGenerator.generatePersonalDigest(user.id, organizationId, daysBack);
  }

  // --- Team Insights (admin) ---

  @Get('team')
  async getTeamInsights(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 7);
    return this.teamInsights.getTeamInsights(organizationId, daysBack);
  }

  // --- Memory Analytics ---

  @Get('memory')
  async getMemoryDashboard(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 30);
    return this.memoryAnalytics.getMemoryDashboard(organizationId, daysBack);
  }

  @Get('memory/profile')
  async getMemoryProfile(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrg(user);
    return this.memoryAnalytics.getOrgMemoryProfile(organizationId);
  }

  @Get('memory/health')
  async getMemoryHealth(@CurrentUser() user: RequestUser) {
    const organizationId = this.requireOrg(user);
    return this.memoryAnalytics.getMemoryHealth(organizationId);
  }

  @Get('memory/feedback')
  async getMemoryFeedback(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 30);
    return this.memoryAnalytics.getFeedbackStats(organizationId, daysBack);
  }

  @Get('memory/drift')
  async getMemoryDrift(@CurrentUser() user: RequestUser, @Query('days') days?: string) {
    const organizationId = this.requireOrg(user);
    const daysBack = this.clampDays(days, 30);
    return this.memoryAnalytics.getPreferenceDrift(organizationId, daysBack);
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
