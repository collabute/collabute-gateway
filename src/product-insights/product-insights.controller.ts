import { Controller, Get, Param, Query, BadRequestException } from '@nestjs/common';
import { CurrentUser } from '@/common/decorators/current-user.decorator';
import type { RequestUser } from '@/session/types';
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
  constructor(private readonly insightsService: ProductInsightsService) {}

  @Get('dashboard')
  async getDashboard(@CurrentUser() user: RequestUser) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.insightsService.getDashboard(organizationId);
  }

  @Get('pain-points')
  async getPainPoints(@CurrentUser() user: RequestUser, @Query() query: InsightsQueryDto) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.insightsService.getPainPoints(organizationId, {
      organizationId,
      category: query.category,
      timeRange: query.timeRange,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
    });
  }

  @Get('feature-requests')
  async getFeatureRequests(@CurrentUser() user: RequestUser, @Query() query: InsightsQueryDto) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.insightsService.getFeatureRequests(organizationId, {
      organizationId,
      category: query.category,
      timeRange: query.timeRange,
      limit: query.limit ? Number(query.limit) : undefined,
      offset: query.offset ? Number(query.offset) : undefined,
    });
  }

  @Get('trends')
  async getTrends(@CurrentUser() user: RequestUser, @Query() query: TrendsQueryDto) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.insightsService.getTrends(organizationId, {
      days: query.days ? Number(query.days) : undefined,
    });
  }

  @Get(':id')
  async getInsight(@CurrentUser() user: RequestUser, @Param('id') id: string) {
    const organizationId = user.activeOrganizationId;
    if (!organizationId) {
      throw new BadRequestException('Organization required');
    }
    return this.insightsService.getInsight(id, organizationId);
  }
}
