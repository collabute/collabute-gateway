import { Controller, Get, Param, Query, BadRequestException } from '@nestjs/common';
import { PosthogAnalyticsService } from '@/intelligence/ai';
import {
  GATEWAY_ANALYTICS_EVENTS,
  trackGatewayEvent,
} from '@/intelligence/analytics/collabute-analytics';
import { CurrentUser } from '@/core/common/decorators/current-user.decorator';
import type { RequestUser } from '@/identity/session/types';
import { ProductInsightsService } from './product-insights.service';
import type { ProductInsightType } from '@/database/schema/product-insights';

class InsightsQueryDto {
  type?: ProductInsightType;
  category?: string;
  timeRange?: 'week' | 'month' | 'quarter' | 'all';
  limit?: number;
  offset?: number;
}

class TrendsQueryDto {
  days?: number;
}

@Controller('api/product-insights')
export class ProductInsightsController {
  constructor(
    private readonly insightsService: ProductInsightsService,
    private readonly analytics: PosthogAnalyticsService,
  ) {}

  @Get('dashboard')
  async getDashboard(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const dashboard = await this.insightsService.getDashboard(organizationId);
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.INSIGHT_DISPLAYED,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'dashboard',
        totalInsights: dashboard.summary.totalInsights,
      },
    });
    return dashboard;
  }

  @Get('pain-points')
  async getPainPoints(@CurrentUser() user: RequestUser, @Query() query: InsightsQueryDto) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const response = await this.insightsService.getPainPoints(organizationId, {
      organizationId,
      category: query.category,
      timeRange: query.timeRange,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
    });
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.INSIGHT_DISPLAYED,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'pain_points',
        total: response.total,
        category: query.category,
        timeRange: query.timeRange,
      },
    });
    return response;
  }

  @Get('feature-requests')
  async getFeatureRequests(@CurrentUser() user: RequestUser, @Query() query: InsightsQueryDto) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const response = await this.insightsService.getFeatureRequests(organizationId, {
      organizationId,
      category: query.category,
      timeRange: query.timeRange,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
    });
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.INSIGHT_DISPLAYED,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'feature_requests',
        total: response.total,
        category: query.category,
        timeRange: query.timeRange,
      },
    });
    return response;
  }

  @Get('trends')
  async getTrends(@CurrentUser() user: RequestUser, @Query() query: TrendsQueryDto) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const trends = await this.insightsService.getTrends(organizationId, {
      days: query.days ? Number(query.days) : undefined,
    });
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.INSIGHT_DISPLAYED,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'trends',
        days: query.days ? Number(query.days) : undefined,
        total: trends.length,
      },
    });
    return trends;
  }

  @Get(':id')
  async getInsight(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const insight = await this.insightsService.getInsight(id, organizationId);
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.INSIGHT_DISPLAYED,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'insight_detail',
        insightId: id,
        insightType: insight.insightType,
      },
    });
    return insight;
  }
}
