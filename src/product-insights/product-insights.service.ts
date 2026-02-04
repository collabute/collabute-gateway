import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { eq, and, desc, sql, gte } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { productInsights, feedbackItems } from '@/database/schema';
import type { ExtractedInsights } from '@/database/schema/feedback';
import type {
  InsightsQueryInput,
  InsightResponse,
  InsightsListResponse,
  DashboardResponse,
  TrendResponse,
} from './product-insights.types';
import { formatInsightResponse } from './product-insights.types';

@Injectable()
export class ProductInsightsService {
  private readonly logger = new Logger(ProductInsightsService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  /**
   * Get insights dashboard with summary data
   */
  async getDashboard(organizationId: string): Promise<DashboardResponse> {
    const db = this.drizzle.db;

    const [painPointsData, featureRequestsData, themesData, feedbackStats, insightsCount] =
      await Promise.all([
        // Top pain points
        db.query.productInsights.findMany({
          where: and(
            eq(productInsights.organizationId, organizationId),
            eq(productInsights.insightType, 'pain_point'),
          ),
          orderBy: [desc(productInsights.impactScore), desc(productInsights.frequency)],
          limit: 10,
        }),
        // Top feature requests
        db.query.productInsights.findMany({
          where: and(
            eq(productInsights.organizationId, organizationId),
            eq(productInsights.insightType, 'feature_request'),
          ),
          orderBy: [desc(productInsights.impactScore), desc(productInsights.frequency)],
          limit: 10,
        }),
        // Top themes
        db.query.productInsights.findMany({
          where: and(
            eq(productInsights.organizationId, organizationId),
            eq(productInsights.insightType, 'theme'),
          ),
          orderBy: [desc(productInsights.frequency)],
          limit: 10,
        }),
        // Feedback statistics
        db
          .select({
            total: sql<number>`count(*)::int`,
            processed: sql<number>`count(*) filter (where ${feedbackItems.processingStatus} = 'completed')::int`,
            positiveCount: sql<number>`count(*) filter (where (${feedbackItems.extractedInsights}->>'sentiment')::jsonb->>'overall' = 'positive')::int`,
            negativeCount: sql<number>`count(*) filter (where (${feedbackItems.extractedInsights}->>'sentiment')::jsonb->>'overall' = 'negative')::int`,
            neutralCount: sql<number>`count(*) filter (where (${feedbackItems.extractedInsights}->>'sentiment')::jsonb->>'overall' = 'neutral')::int`,
            lastProcessed: sql<Date>`max(${feedbackItems.processedAt})`,
          })
          .from(feedbackItems)
          .where(eq(feedbackItems.organizationId, organizationId)),
        // Total insights count
        db
          .select({ count: sql<number>`count(*)::int` })
          .from(productInsights)
          .where(eq(productInsights.organizationId, organizationId)),
      ]);

    const stats = feedbackStats[0];
    const total = stats?.total ?? 0;
    const sentimentTotal =
      (stats?.positiveCount ?? 0) + (stats?.negativeCount ?? 0) + (stats?.neutralCount ?? 0);

    // Find trending items (increasing trend)
    const trendingPainPoints = painPointsData.filter((p) => p.trend === 'increasing');
    const trendingFeatures = featureRequestsData.filter((f) => f.trend === 'increasing');

    return {
      painPoints: {
        total: painPointsData.length,
        topItems: painPointsData.slice(0, 5).map(formatInsightResponse),
        trending: trendingPainPoints.slice(0, 3).map(formatInsightResponse),
      },
      featureRequests: {
        total: featureRequestsData.length,
        topItems: featureRequestsData.slice(0, 5).map(formatInsightResponse),
        trending: trendingFeatures.slice(0, 3).map(formatInsightResponse),
      },
      themes: themesData.map((t) => ({
        name: t.title,
        frequency: t.frequency,
        trend: t.trend,
      })),
      sentiment: {
        positive: stats?.positiveCount ?? 0,
        neutral: stats?.neutralCount ?? 0,
        negative: stats?.negativeCount ?? 0,
        averageScore:
          sentimentTotal > 0
            ? ((stats?.positiveCount ?? 0) - (stats?.negativeCount ?? 0)) / sentimentTotal
            : 0,
      },
      summary: {
        totalFeedback: total,
        processedFeedback: stats?.processed ?? 0,
        totalInsights: insightsCount[0]?.count ?? 0,
        lastProcessedAt: stats?.lastProcessed ?? null,
      },
    };
  }

  /**
   * Get pain points
   */
  async getPainPoints(
    organizationId: string,
    query: InsightsQueryInput,
  ): Promise<InsightsListResponse> {
    return this.getInsightsByType(organizationId, 'pain_point', query);
  }

  /**
   * Get feature requests
   */
  async getFeatureRequests(
    organizationId: string,
    query: InsightsQueryInput,
  ): Promise<InsightsListResponse> {
    return this.getInsightsByType(organizationId, 'feature_request', query);
  }

  /**
   * Get insights by type
   */
  async getInsightsByType(
    organizationId: string,
    insightType: string,
    query: InsightsQueryInput,
  ): Promise<InsightsListResponse> {
    const db = this.drizzle.db;
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;

    const conditions = [
      eq(productInsights.organizationId, organizationId),
      eq(
        productInsights.insightType,
        insightType as import('@/database/schema/product-insights').ProductInsightType,
      ),
    ];

    if (query.category) {
      conditions.push(eq(productInsights.category, query.category));
    }

    if (query.timeRange && query.timeRange !== 'all') {
      const now = new Date();
      let startDate: Date;
      switch (query.timeRange) {
        case 'week':
          startDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
          break;
        case 'month':
          startDate = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
          break;
        case 'quarter':
          startDate = new Date(now.getTime() - 90 * 24 * 60 * 60 * 1000);
          break;
        default:
          startDate = new Date(0);
      }
      conditions.push(gte(productInsights.lastSeenAt, startDate));
    }

    const [insights, countResult] = await Promise.all([
      db
        .select()
        .from(productInsights)
        .where(and(...conditions))
        .orderBy(desc(productInsights.impactScore), desc(productInsights.frequency))
        .limit(limit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(productInsights)
        .where(and(...conditions)),
    ]);

    return {
      insights: insights.map(formatInsightResponse),
      total: countResult[0]?.count ?? 0,
      limit,
      offset,
    };
  }

  /**
   * Get single insight by ID
   */
  async getInsight(insightId: string, organizationId: string): Promise<InsightResponse> {
    const db = this.drizzle.db;

    const insight = await db.query.productInsights.findFirst({
      where: and(
        eq(productInsights.id, insightId),
        eq(productInsights.organizationId, organizationId),
      ),
    });

    if (!insight) {
      throw new NotFoundException(`Insight ${insightId} not found`);
    }

    return formatInsightResponse(insight);
  }

  /**
   * Get trends over time
   */
  async getTrends(organizationId: string, query: { days?: number }): Promise<TrendResponse[]> {
    const db = this.drizzle.db;
    const days = query.days ?? 30;
    const startDate = new Date(Date.now() - days * 24 * 60 * 60 * 1000);

    // Get insights with trend data
    const insights = await db.query.productInsights.findMany({
      where: and(
        eq(productInsights.organizationId, organizationId),
        gte(productInsights.lastSeenAt, startDate),
        sql`${productInsights.trend} IS NOT NULL`,
      ),
      orderBy: [desc(productInsights.trendScore)],
      limit: 20,
    });

    return insights.map((insight) => ({
      period: `${days}d`,
      theme: insight.title,
      frequency: insight.frequency,
      change: (insight.trendScore ?? 0) * insight.frequency,
      changePercent: (insight.trendScore ?? 0) * 100,
      trend: insight.trend ?? 'stable',
    }));
  }

  /**
   * Aggregate insights from processed feedback
   * Called after feedback processing to update product insights
   */
  async aggregateInsightsFromFeedback(feedbackId: string, organizationId: string): Promise<void> {
    const db = this.drizzle.db;

    const feedback = await db.query.feedbackItems.findFirst({
      where: eq(feedbackItems.id, feedbackId),
    });

    if (!feedback || !feedback.extractedInsights) {
      this.logger.warn(`No insights to aggregate from feedback ${feedbackId}`);
      return;
    }

    const insights = feedback.extractedInsights as ExtractedInsights;

    // Process pain points
    for (const painPoint of insights.painPoints) {
      // Ensure context is present - fallback to text if missing (defensive handling)
      const context = painPoint.context?.trim() || painPoint.text;
      await this.upsertInsight({
        organizationId,
        insightType: 'pain_point',
        title: painPoint.text,
        feedbackId,
        sourceQuote: {
          text: context,
          feedbackId,
          sourceType: feedback.sourceType,
        },
        impactMultiplier:
          painPoint.severity === 'high' ? 1.5 : painPoint.severity === 'medium' ? 1.0 : 0.5,
      });
    }

    // Process feature requests
    for (const featureRequest of insights.featureRequests) {
      // Ensure context is present - fallback to text if missing (defensive handling)
      const context = featureRequest.context?.trim() || featureRequest.text;
      await this.upsertInsight({
        organizationId,
        insightType: 'feature_request',
        title: featureRequest.text,
        feedbackId,
        sourceQuote: {
          text: context,
          feedbackId,
          sourceType: feedback.sourceType,
        },
        impactMultiplier:
          featureRequest.priority === 'high'
            ? 1.5
            : featureRequest.priority === 'medium'
              ? 1.0
              : 0.5,
      });
    }

    // Process themes
    for (const theme of insights.themes) {
      await this.upsertInsight({
        organizationId,
        insightType: 'theme',
        title: theme.name,
        feedbackId,
        impactMultiplier: theme.confidence,
      });
    }

    this.logger.log(`Aggregated insights from feedback ${feedbackId}`);
  }

  /**
   * Upsert insight - create or update existing
   */
  private async upsertInsight(params: {
    organizationId: string;
    insightType: string;
    title: string;
    feedbackId: string;
    sourceQuote?: {
      text: string;
      feedbackId: string;
      sourceType: string;
    };
    impactMultiplier?: number;
  }): Promise<void> {
    const db = this.drizzle.db;
    const now = new Date();

    // Look for existing insight with similar title
    const existing = await db.query.productInsights.findFirst({
      where: and(
        eq(productInsights.organizationId, params.organizationId),
        eq(
          productInsights.insightType,
          params.insightType as import('@/database/schema/product-insights').ProductInsightType,
        ),
        sql`lower(${productInsights.title}) = lower(${params.title})`,
      ),
    });

    if (existing) {
      // Update existing insight
      const relatedFeedbackIds = existing.relatedFeedbackIds ?? [];
      if (!relatedFeedbackIds.includes(params.feedbackId)) {
        relatedFeedbackIds.push(params.feedbackId);
      }

      const sourceQuotes = existing.sourceQuotes ?? [];
      if (params.sourceQuote) {
        sourceQuotes.push(params.sourceQuote);
      }

      // Recalculate impact score
      const newFrequency = existing.frequency + 1;
      const impactScore = Math.min(
        1,
        (existing.impactScore ?? 0.5) + 0.05 * (params.impactMultiplier ?? 1),
      );

      await db
        .update(productInsights)
        .set({
          frequency: newFrequency,
          lastSeenAt: now,
          relatedFeedbackIds,
          sourceQuotes: sourceQuotes.slice(-10), // Keep last 10 quotes
          impactScore,
          trend: this.calculateTrend(existing.firstSeenAt, now, newFrequency),
        })
        .where(eq(productInsights.id, existing.id));
    } else {
      // Create new insight
      await db.insert(productInsights).values({
        organizationId: params.organizationId,
        insightType:
          params.insightType as import('@/database/schema/product-insights').ProductInsightType,
        title: params.title,
        frequency: 1,
        uniqueUsers: 1,
        firstSeenAt: now,
        lastSeenAt: now,
        impactScore: 0.5 * (params.impactMultiplier ?? 1),
        relatedFeedbackIds: [params.feedbackId],
        sourceQuotes: params.sourceQuote ? [params.sourceQuote] : [],
        trend: 'stable',
      });
    }
  }

  private calculateTrend(
    firstSeenAt: Date,
    lastSeenAt: Date,
    frequency: number,
  ): 'increasing' | 'stable' | 'decreasing' {
    const daysSinceFirst = Math.max(
      1,
      (lastSeenAt.getTime() - firstSeenAt.getTime()) / (24 * 60 * 60 * 1000),
    );
    const averagePerDay = frequency / daysSinceFirst;

    // Simple heuristic: if more than 1 per week, it's increasing
    if (averagePerDay > 1 / 7) return 'increasing';
    if (averagePerDay < 1 / 30) return 'decreasing';
    return 'stable';
  }
}
