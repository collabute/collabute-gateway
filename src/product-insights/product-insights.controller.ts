import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { AuthGuard } from '@/common/guards/auth.guard';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import { ProductInsightsService } from './product-insights.service';
import type { ProductInsightType } from '@/database/schema/product-insights';

interface UserContext {
  userId: string;
  organizationId: string;
}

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
@UseGuards(AuthGuard)
export class ProductInsightsController {
  constructor(private readonly insightsService: ProductInsightsService) {}

  @Get('dashboard')
  async getDashboard(@CurrentUser() user: UserContext) {
    return this.insightsService.getDashboard(user.organizationId);
  }

  @Get('pain-points')
  async getPainPoints(@CurrentUser() user: UserContext, @Query() query: InsightsQueryDto) {
    return this.insightsService.getPainPoints(user.organizationId, {
      organizationId: user.organizationId,
      category: query.category,
      timeRange: query.timeRange,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
    });
  }

  @Get('feature-requests')
  async getFeatureRequests(@CurrentUser() user: UserContext, @Query() query: InsightsQueryDto) {
    return this.insightsService.getFeatureRequests(user.organizationId, {
      organizationId: user.organizationId,
      category: query.category,
      timeRange: query.timeRange,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
    });
  }

  @Get('trends')
  async getTrends(@CurrentUser() user: UserContext, @Query() query: TrendsQueryDto) {
    return this.insightsService.getTrends(user.organizationId, {
      days: query.days ? Number(query.days) : undefined,
    });
  }

  @Get(':id')
  async getInsight(@CurrentUser() user: UserContext, @Param('id') id: string) {
    return this.insightsService.getInsight(id, user.organizationId);
  }
}
