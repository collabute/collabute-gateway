import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { eq, and, desc, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { buildRecommendations, productInsights, feedbackItems } from '@/database/schema';
import { RecommendationsAiService } from '@/ai/recommendations-ai.service';
import { createId } from '@/database/schema';
import type {
  RecommendationsQueryInput,
  RecommendationResponse,
  RecommendationsListResponse,
} from './build-recommendations.types';
import { formatRecommendationResponse } from './build-recommendations.types';

@Injectable()
export class BuildRecommendationsService {
  private readonly logger = new Logger(BuildRecommendationsService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly recommendationsAiService: RecommendationsAiService,
  ) {}

  /**
   * Get recommendations with filtering
   */
  async getRecommendations(
    organizationId: string,
    query: RecommendationsQueryInput,
  ): Promise<RecommendationsListResponse> {
    const db = this.drizzle.db;
    const limit = query.limit ?? 50;
    const offset = query.offset ?? 0;

    const conditions = [eq(buildRecommendations.organizationId, organizationId)];

    if (query.status) {
      conditions.push(eq(buildRecommendations.status, query.status));
    }

    if (query.priority) {
      conditions.push(eq(buildRecommendations.priority, query.priority));
    }

    const [recommendations, countResult] = await Promise.all([
      db
        .select()
        .from(buildRecommendations)
        .where(and(...conditions))
        .orderBy(desc(buildRecommendations.overallScore))
        .limit(limit)
        .offset(offset),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(buildRecommendations)
        .where(and(...conditions)),
    ]);

    return {
      recommendations: recommendations.map(formatRecommendationResponse),
      total: countResult[0]?.count ?? 0,
      limit,
      offset,
    };
  }

  /**
   * Get single recommendation by ID
   */
  async getRecommendation(
    recommendationId: string,
    organizationId: string,
  ): Promise<RecommendationResponse> {
    const db = this.drizzle.db;

    const recommendation = await db.query.buildRecommendations.findFirst({
      where: and(
        eq(buildRecommendations.id, recommendationId),
        eq(buildRecommendations.organizationId, organizationId),
      ),
    });

    if (!recommendation) {
      throw new NotFoundException(`Recommendation ${recommendationId} not found`);
    }

    return formatRecommendationResponse(recommendation);
  }

  /**
   * Approve a recommendation
   */
  async approve(
    recommendationId: string,
    organizationId: string,
    userId: string,
  ): Promise<RecommendationResponse> {
    const db = this.drizzle.db;

    const recommendation = await db.query.buildRecommendations.findFirst({
      where: and(
        eq(buildRecommendations.id, recommendationId),
        eq(buildRecommendations.organizationId, organizationId),
      ),
    });

    if (!recommendation) {
      throw new NotFoundException(`Recommendation ${recommendationId} not found`);
    }

    const [updated] = await db
      .update(buildRecommendations)
      .set({
        status: 'approved',
        approvedAt: new Date(),
        approvedByUserId: userId,
      })
      .where(eq(buildRecommendations.id, recommendationId))
      .returning();

    this.logger.log(`Approved recommendation ${recommendationId}`);
    return formatRecommendationResponse(updated);
  }

  /**
   * Reject a recommendation
   */
  async reject(
    recommendationId: string,
    organizationId: string,
    userId: string,
    reason?: string,
  ): Promise<RecommendationResponse> {
    const db = this.drizzle.db;

    const recommendation = await db.query.buildRecommendations.findFirst({
      where: and(
        eq(buildRecommendations.id, recommendationId),
        eq(buildRecommendations.organizationId, organizationId),
      ),
    });

    if (!recommendation) {
      throw new NotFoundException(`Recommendation ${recommendationId} not found`);
    }

    const [updated] = await db
      .update(buildRecommendations)
      .set({
        status: 'rejected',
        rejectedAt: new Date(),
        rejectedByUserId: userId,
        rejectionReason: reason,
      })
      .where(eq(buildRecommendations.id, recommendationId))
      .returning();

    this.logger.log(`Rejected recommendation ${recommendationId}`);
    return formatRecommendationResponse(updated);
  }

  /**
   * Link recommendation to a task
   */
  async linkToTask(
    recommendationId: string,
    taskId: string,
    suggestionId?: string,
  ): Promise<RecommendationResponse> {
    const db = this.drizzle.db;

    const [updated] = await db
      .update(buildRecommendations)
      .set({
        relatedTaskId: taskId,
        relatedSuggestionId: suggestionId,
        status: 'in_progress',
      })
      .where(eq(buildRecommendations.id, recommendationId))
      .returning();

    if (!updated) {
      throw new NotFoundException(`Recommendation ${recommendationId} not found`);
    }

    return formatRecommendationResponse(updated);
  }

  /**
   * Generate new recommendations for an organization
   * Uses AI to analyze feedback and insights
   */
  async generateRecommendations(organizationId: string): Promise<RecommendationResponse[]> {
    const db = this.drizzle.db;

    // Fetch all insights and recent feedback
    const [insights, feedback, existing] = await Promise.all([
      db.query.productInsights.findMany({
        where: eq(productInsights.organizationId, organizationId),
        orderBy: [desc(productInsights.impactScore)],
        limit: 50,
      }),
      db.query.feedbackItems.findMany({
        where: and(
          eq(feedbackItems.organizationId, organizationId),
          eq(feedbackItems.processingStatus, 'completed'),
        ),
        orderBy: [desc(feedbackItems.submittedAt)],
        limit: 100,
      }),
      db.query.buildRecommendations.findMany({
        where: eq(buildRecommendations.organizationId, organizationId),
        orderBy: [desc(buildRecommendations.overallScore)],
        limit: 20,
      }),
    ]);

    if (insights.length === 0 && feedback.length === 0) {
      this.logger.warn(
        `No insights or feedback to generate recommendations for org ${organizationId}`,
      );
      return [];
    }

    // Generate new recommendations using AI
    const newRecommendations = await this.recommendationsAiService.generateRecommendations({
      insights,
      feedback,
      organizationId,
      existingRecommendations: existing.map((r: typeof buildRecommendations.$inferSelect) => ({
        title: r.title,
        status: r.status,
      })),
    });

    // Save recommendations
    const batchId = createId();
    const saved: RecommendationResponse[] = [];

    for (const rec of newRecommendations) {
      // Calculate effort score (inverted - higher = easier)
      const effortScoreMap: Record<string, number> = {
        small: 0.9,
        medium: 0.6,
        large: 0.3,
        xlarge: 0.1,
      };

      const [inserted] = await db
        .insert(buildRecommendations)
        .values({
          title: rec.title,
          description: rec.description,
          rationale: rec.rationale,
          demandScore: rec.demandScore,
          impactScore: rec.impactScore,
          effortScore: effortScoreMap[rec.effortEstimate] ?? 0.5,
          overallScore: rec.overallScore ?? 0.5,
          recommendationType: rec.recommendationType,
          priority: rec.priority,
          effortEstimate: rec.effortEstimate,
          supportingFeedbackIds: rec.supportingFeedbackIds,
          supportingInsightIds: rec.supportingInsightIds,
          userQuotes: rec.userQuotes,
          dependencies: rec.dependencies,
          status: 'suggested',
          generatedAt: new Date(),
          generationBatchId: batchId,
          organizationId,
        })
        .returning();

      saved.push(formatRecommendationResponse(inserted));
    }

    this.logger.log(`Generated ${saved.length} recommendations for org ${organizationId}`);
    return saved;
  }
}
