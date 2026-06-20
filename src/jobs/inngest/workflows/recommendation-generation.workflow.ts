import { inngest } from '../inngest.client';
import type { InngestStep, RecommendationGenerateEventData } from '../inngest.types';
import type { BuildRecommendationsService } from '@/intelligence/build-recommendations/build-recommendations.service';
import type { ContextPublisherService } from '@/intelligence/context-graph/services/context-publisher.service';

export interface RecommendationGenerationDependencies {
  recommendationsService: BuildRecommendationsService;
  contextPublisher: ContextPublisherService;
}

/**
 * Workflow: Generate build recommendations for an organization
 * - Fetch insights and feedback
 * - Generate recommendations using AI
 * - Store and publish to context graph
 */
export function createRecommendationGenerationWorkflow(deps: RecommendationGenerationDependencies) {
  return inngest.createFunction(
    {
      id: 'recommendation-generation',
      name: 'Generate Build Recommendations',
      retries: 2,
      concurrency: {
        // Only one recommendation generation per org at a time
        scope: 'env',
        key: 'event.data.organizationId',
        limit: 1,
      },
    },
    { event: 'recommendation/generate' },
    async ({
      event,
      step,
    }: {
      event: { name: 'recommendation/generate'; data: RecommendationGenerateEventData };
      step: InngestStep;
    }) => {
      const { organizationId, triggeredBy } = event.data;

      // Step 1: Generate recommendations
      const recommendations = await step.run('generate-recommendations', async () => {
        return deps.recommendationsService.generateRecommendations(organizationId);
      });

      if (recommendations.length === 0) {
        return {
          success: true,
          count: 0,
          message: 'No new recommendations generated',
        };
      }

      // Step 2: Publish each recommendation to context graph
      await step.run('publish-to-context-graph', async () => {
        for (const rec of recommendations) {
          await deps.contextPublisher.publishRecommendationGenerated({
            recommendationId: rec.id,
            organizationId,
            title: rec.title,
            recommendationType: rec.recommendationType,
            priority: rec.priority,
            overallScore: rec.overallScore,
            supportingInsightIds: rec.supportingInsightIds || [],
            supportingFeedbackIds: rec.supportingFeedbackIds || [],
            generationBatchId: rec.generationBatchId || `batch-${Date.now()}`,
          });
        }
      });

      return {
        success: true,
        count: recommendations.length,
        triggeredBy,
        recommendationIds: recommendations.map((r: { id: string }) => r.id),
      };
    },
  );
}

/**
 * Workflow: Scheduled recommendation generation
 * Runs periodically to generate fresh recommendations
 */
export function createScheduledRecommendationWorkflow(_deps: RecommendationGenerationDependencies) {
  return inngest.createFunction(
    {
      id: 'scheduled-recommendation-generation',
      name: 'Scheduled Recommendation Generation',
    },
    // Run every day at 6 AM UTC
    { cron: '0 6 * * *' },
    async ({ step }: { step: InngestStep }) => {
      // Get all organizations with active feedback
      // This would be a proper query in production
      const organizationIds: string[] = []; // Placeholder

      for (const organizationId of organizationIds) {
        await step.sendEvent(`generate-for-${organizationId}`, {
          name: 'recommendation/generate',
          data: {
            organizationId,
            triggeredBy: 'scheduled',
          },
        });
      }

      return {
        success: true,
        organizationsQueued: organizationIds.length,
      };
    },
  );
}
