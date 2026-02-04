import { Controller, Get, Post, Param, Body, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@/common/guards/auth.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { BuildRecommendationsService } from './build-recommendations.service';
import { TaskServiceClient } from '@/common/clients/task-service.client';
import type {
  RecommendationPriority,
  RecommendationStatus,
} from '@/database/schema/build-recommendations';

interface UserContext {
  userId: string;
  organizationId: string;
}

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
@UseGuards(AuthGuard)
export class BuildRecommendationsController {
  constructor(
    private readonly recommendationsService: BuildRecommendationsService,
    private readonly taskServiceClient: TaskServiceClient,
  ) {}

  @Get()
  async getRecommendations(
    @CurrentUser() user: UserContext,
    @Query() query: RecommendationsQueryDto,
  ) {
    return this.recommendationsService.getRecommendations(user.organizationId, {
      organizationId: user.organizationId,
      status: query.status,
      priority: query.priority,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
    });
  }

  @Get(':id')
  async getRecommendation(@CurrentUser() user: UserContext, @Param('id') id: string) {
    return this.recommendationsService.getRecommendation(id, user.organizationId);
  }

  @Post(':id/approve')
  async approveRecommendation(
    @CurrentUser() user: UserContext,
    @Param('id') id: string,
    @Body() dto: ApproveRecommendationDto,
  ) {
    const recommendation = await this.recommendationsService.approve(
      id,
      user.organizationId,
      user.userId,
    );

    // If dto.createTask is true, call task service to create task
    if (dto.createTask) {
      try {
        const result = await this.taskServiceClient.createTaskFromRecommendation({
          recommendationId: id,
          organizationId: user.organizationId,
          userId: user.userId,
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
    @CurrentUser() user: UserContext,
    @Param('id') id: string,
    @Body() dto: RejectRecommendationDto,
  ) {
    return this.recommendationsService.reject(id, user.organizationId, user.userId, dto.reason);
  }

  @Post('generate')
  async generateRecommendations(@CurrentUser() user: UserContext) {
    return this.recommendationsService.generateRecommendations(user.organizationId);
  }
}
