import { inngest } from '../inngest.client';
import type {
  InngestStep,
  FeedbackProcessEventData,
  FeedbackBatchProcessEventData,
} from '../inngest.types';
import type { FeedbackService } from '@/intelligence/feedback/feedback.service';
import type { ProductInsightsService } from '@/intelligence/product-insights/product-insights.service';
import type { ContextPublisherService } from '@/intelligence/context-graph/services/context-publisher.service';

export interface FeedbackProcessingDependencies {
  feedbackService: FeedbackService;
  insightsService: ProductInsightsService;
  contextPublisher: ContextPublisherService;
}

/**
 * Workflow: Process individual feedback item
 * - Extract insights using AI
 * - Generate embedding
 * - Aggregate into product insights
 * - Publish to context graph
 */
export function createFeedbackProcessingWorkflow(deps: FeedbackProcessingDependencies) {
  return inngest.createFunction(
    {
      id: 'feedback-processing',
      name: 'Process Feedback Item',
      retries: 3,
    },
    { event: 'feedback/process' },
    async ({
      event,
      step,
    }: {
      event: { name: 'feedback/process'; data: FeedbackProcessEventData };
      step: InngestStep;
    }) => {
      const { feedbackId, organizationId } = event.data;

      // Step 1: Process feedback with AI (extract insights + embedding)
      const processedFeedback = await step.run('process-feedback', async () => {
        return deps.feedbackService.processFeedback(feedbackId);
      });

      // Step 2: Aggregate insights from this feedback
      await step.run('aggregate-insights', async () => {
        return deps.insightsService.aggregateInsightsFromFeedback(feedbackId, organizationId);
      });

      // Step 3: Publish to context graph
      await step.run('publish-to-context-graph', async () => {
        const insights = processedFeedback.extractedInsights;
        if (insights) {
          await deps.contextPublisher.publishFeedbackProcessed({
            feedbackId,
            organizationId,
            sourceType: processedFeedback.sourceType,
            title: processedFeedback.title,
            extractedInsights: {
              painPointCount: insights.painPoints?.length || 0,
              featureRequestCount: insights.featureRequests?.length || 0,
              themes: insights.themes?.map((t: { name: string }) => t.name) || [],
              sentiment: insights.sentiment?.overall || 'neutral',
            },
            submittedByEmail: processedFeedback.submittedByEmail ?? undefined,
          });
        }
      });

      // Step 4: Check if we should trigger recommendation generation
      const pendingFeedbackCount = await step.run('check-recommendation-trigger', async () => {
        // Get count of processed feedback since last recommendation generation
        // This would be a proper query in production
        return 0; // Placeholder
      });

      // If we have enough new feedback, trigger recommendation generation
      if (pendingFeedbackCount >= 10) {
        await step.sendEvent('trigger-recommendations', {
          name: 'recommendation/generate',
          data: {
            organizationId,
            triggeredBy: 'feedback_threshold',
          },
        });
      }

      return {
        success: true,
        feedbackId,
        processed: true,
      };
    },
  );
}

/**
 * Workflow: Batch process multiple feedback items
 */
export function createFeedbackBatchProcessingWorkflow(_deps: FeedbackProcessingDependencies) {
  return inngest.createFunction(
    {
      id: 'feedback-batch-processing',
      name: 'Batch Process Feedback',
      retries: 2,
    },
    { event: 'feedback/batch-process' },
    async ({
      event,
      step,
    }: {
      event: { name: 'feedback/batch-process'; data: FeedbackBatchProcessEventData };
      step: InngestStep;
    }) => {
      const { feedbackIds, organizationId } = event.data;

      // Process each feedback item by sending individual events
      // This allows for better parallelism and retry handling
      await step.sendEvent(
        'process-individual',
        feedbackIds.map((feedbackId: string) => ({
          name: 'feedback/process' as const,
          data: {
            feedbackId,
            organizationId,
          },
        })),
      );

      return {
        success: true,
        count: feedbackIds.length,
      };
    },
  );
}
