import type { FeedbackService } from '@/intelligence/feedback/feedback.service';
import type { ProductInsightsService } from '@/intelligence/product-insights/product-insights.service';
import type { BuildRecommendationsService } from '@/intelligence/build-recommendations/build-recommendations.service';
import type { FeedbackIntegrationsService } from '@/integrations/feedback-integrations/feedback-integrations.service';
import type { ContextPublisherService } from '@/intelligence/context-graph/services/context-publisher.service';
import type { CannyProvider } from '@/integrations/feedback-integrations/providers/canny.provider';
import type { IntercomProvider } from '@/integrations/feedback-integrations/providers/intercom.provider';

import {
  createFeedbackProcessingWorkflow,
  createFeedbackBatchProcessingWorkflow,
} from './workflows/feedback-processing.workflow';
import {
  createRecommendationGenerationWorkflow,
  createScheduledRecommendationWorkflow,
} from './workflows/recommendation-generation.workflow';
import {
  createIntegrationSyncWorkflow,
  createScheduledIntegrationSyncWorkflow,
} from './workflows/integration-sync.workflow';
import {
  createJiraWebhookRefreshWorkflow,
  createWebhookRegistrationRetryWorkflow,
  type WebhookLifecycleDependencies,
} from './workflows/webhook-lifecycle.workflow';

export interface InngestProductDependencies {
  feedbackService: FeedbackService;
  insightsService: ProductInsightsService;
  recommendationsService: BuildRecommendationsService;
  integrationsService: FeedbackIntegrationsService;
  contextPublisher: ContextPublisherService;
  cannyProvider: CannyProvider;
  intercomProvider: IntercomProvider;
  webhook?: WebhookLifecycleDependencies;
}

export function createInngestFunctions(deps: InngestProductDependencies) {
  return [
    // Feedback processing workflows
    createFeedbackProcessingWorkflow({
      feedbackService: deps.feedbackService,
      insightsService: deps.insightsService,
      contextPublisher: deps.contextPublisher,
    }),
    createFeedbackBatchProcessingWorkflow({
      feedbackService: deps.feedbackService,
      insightsService: deps.insightsService,
      contextPublisher: deps.contextPublisher,
    }),

    // Recommendation workflows
    createRecommendationGenerationWorkflow({
      recommendationsService: deps.recommendationsService,
      contextPublisher: deps.contextPublisher,
    }),
    createScheduledRecommendationWorkflow({
      recommendationsService: deps.recommendationsService,
      contextPublisher: deps.contextPublisher,
    }),

    // Integration sync workflows
    createIntegrationSyncWorkflow({
      integrationsService: deps.integrationsService,
      feedbackService: deps.feedbackService,
      cannyProvider: deps.cannyProvider,
      intercomProvider: deps.intercomProvider,
    }),
    createScheduledIntegrationSyncWorkflow({
      integrationsService: deps.integrationsService,
      feedbackService: deps.feedbackService,
      cannyProvider: deps.cannyProvider,
      intercomProvider: deps.intercomProvider,
    }),

    // Webhook lifecycle workflows (only if deps provided)
    ...(deps.webhook
      ? [
          createJiraWebhookRefreshWorkflow(deps.webhook),
          createWebhookRegistrationRetryWorkflow(deps.webhook),
        ]
      : []),
  ];
}
