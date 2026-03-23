import { Controller, Get, Post, Param, Body, Query, BadRequestException } from '@nestjs/common';
import { PosthogAnalyticsService } from '@/ai';
import {
  GATEWAY_ANALYTICS_EVENTS,
  trackGatewayEvent,
} from '@/analytics/collabute-analytics';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { RequestUser } from '@/session/types';
import { BuildRecommendationsService } from './build-recommendations.service';
import { TaskServiceClient } from '@/common/clients/task-service.client';
import type {
  RecommendationPriority,
  RecommendationStatus,
} from '@/database/schema/build-recommendations';

class RecommendationsQueryDto {
  status?: RecommendationStatus;
  priority?: RecommendationPriority;
  limit?: number;
  offset?: number;
}

class ApproveRecommendationDto {
  createTask?: boolean;
}

class RejectRecommendationDto {
  reason?: string;
}

@Controller('api/build-recommendations')
export class BuildRecommendationsController {
  constructor(
    private readonly recommendationsService: BuildRecommendationsService,
    private readonly taskServiceClient: TaskServiceClient,
    private readonly analytics: PosthogAnalyticsService,
  ) {}

  @Get()
  async getRecommendations(
    @CurrentUser() user: RequestUser,
    @Query() query: RecommendationsQueryDto,
  ) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const response = await this.recommendationsService.getRecommendations(organizationId, {
      organizationId,
      status: query.status,
      priority: query.priority,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
    });

    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.RECOMMENDATION_DISPLAYED,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'recommendations_list',
        total: response.total,
        status: query.status,
        priority: query.priority,
      },
    });

    return response;
  }

  @Get(':id')
  async getRecommendation(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const recommendation = await this.recommendationsService.getRecommendation(id, organizationId);
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.RECOMMENDATION_DISPLAYED,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'recommendation_detail',
        recommendationId: id,
        recommendationType: recommendation.recommendationType,
        status: recommendation.status,
      },
    });
    return recommendation;
  }

  @Post(':id/approve')
  async approveRecommendation(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: ApproveRecommendationDto,
  ) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const recommendation = await this.recommendationsService.approve(id, organizationId, user.id);

    // If dto.createTask is true, call task service to create task
    if (dto.createTask) {
      try {
        const result = await this.taskServiceClient.createTaskFromRecommendation({
          recommendationId: id,
          organizationId,
          userId: user.id,
        });

        // Link the recommendation to the created task suggestion
        if (result.suggestionId) {
          await this.recommendationsService.linkToTask(
            id,
            result.suggestionId,
            result.suggestionId,
          );
        }
      } catch (error) {
        // Log error but don't fail the approval
        console.error('Failed to create task from recommendation:', error);
      }
    }

    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.RECOMMENDATION_ACCEPTED,
      distinctId: user.id,
      organizationId,
      properties: {
        recommendationId: id,
        createTask: Boolean(dto.createTask),
        recommendationType: recommendation.recommendationType,
      },
    });
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.INSIGHT_ACTED_UPON,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'recommendation_approval',
        recommendationId: id,
        action: 'approve',
      },
    });

    return recommendation;
  }

  @Post(':id/reject')
  async rejectRecommendation(
    @CurrentUser() user: RequestUser,
    @Param('id') id: string,
    @Body() dto: RejectRecommendationDto,
  ) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const recommendation = await this.recommendationsService.reject(
      id,
      organizationId,
      user.id,
      dto.reason,
    );

    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.RECOMMENDATION_REJECTED,
      distinctId: user.id,
      organizationId,
      properties: {
        recommendationId: id,
        reason: dto.reason,
        recommendationType: recommendation.recommendationType,
      },
    });
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.INSIGHT_ACTED_UPON,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'recommendation_rejection',
        recommendationId: id,
        action: 'reject',
      },
    });

    return recommendation;
  }

  @Post('generate')
  async generateRecommendations(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    const recommendations = await this.recommendationsService.generateRecommendations(organizationId);
    trackGatewayEvent(this.analytics, {
      event: GATEWAY_ANALYTICS_EVENTS.RECOMMENDATION_DISPLAYED,
      distinctId: user.id,
      organizationId,
      properties: {
        surface: 'recommendation_generate',
        total: recommendations.length,
      },
    });
    return recommendations;
  }
}
