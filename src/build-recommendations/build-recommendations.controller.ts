import { Controller, Get, Post, Param, Body, Query, BadRequestException } from '@nestjs/common';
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
    return this.recommendationsService.getRecommendations(organizationId, {
      organizationId,
      status: query.status,
      priority: query.priority,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
    });
  }

  @Get(':id')
  async getRecommendation(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.recommendationsService.getRecommendation(id, organizationId);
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
    const recommendation = await this.recommendationsService.approve(
      id,
      organizationId,
      user.id,
    );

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
    return this.recommendationsService.reject(id, organizationId, user.id, dto.reason);
  }

  @Post('generate')
  async generateRecommendations(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.recommendationsService.generateRecommendations(organizationId);
  }
}
