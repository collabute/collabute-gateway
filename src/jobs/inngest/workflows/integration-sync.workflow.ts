import { inngest } from '../inngest.client';
import type { InngestStep, IntegrationSyncEventData } from '../inngest.types';
import type { FeedbackIntegrationsService } from '@/integrations/feedback-integrations/feedback-integrations.service';
import type { FeedbackService } from '@/intelligence/feedback/feedback.service';
import type { CannyProvider } from '@/integrations/feedback-integrations/providers/canny.provider';
import type { IntercomProvider } from '@/integrations/feedback-integrations/providers/intercom.provider';

export interface IntegrationSyncDependencies {
  integrationsService: FeedbackIntegrationsService;
  feedbackService: FeedbackService;
  cannyProvider: CannyProvider;
  intercomProvider: IntercomProvider;
}

/**
 * Workflow: Sync feedback from an integration
 */
export function createIntegrationSyncWorkflow(deps: IntegrationSyncDependencies) {
  return inngest.createFunction(
    {
      id: 'integration-sync',
      name: 'Sync Integration Feedback',
      retries: 3,
      concurrency: {
        scope: 'env',
        key: 'event.data.integrationId',
        limit: 1,
      },
    },
    { event: 'integration/sync' },
    async ({
      event,
      step,
    }: {
      event: { name: 'integration/sync'; data: IntegrationSyncEventData };
      step: InngestStep;
    }) => {
      const { integrationId, organizationId, fullSync } = event.data;

      // Step 1: Get integration details and access token
      const integration = await step.run('get-integration', async () => {
        return deps.integrationsService.getIntegration(integrationId, organizationId);
      });

      if (!integration) {
        throw new Error(`Integration ${integrationId} not found`);
      }

      // Get access token securely from the service
      const accessToken = await step.run('get-access-token', async () => {
        return deps.integrationsService.getAccessToken(integrationId, organizationId);
      });

      if (!accessToken) {
        throw new Error(`Access token not available for integration ${integrationId}`);
      }

      let syncedCount = 0;
      const feedbackIds: string[] = [];

      // Step 2: Sync based on provider type
      switch (integration.providerType) {
        case 'canny': {
          const posts = await step.run('fetch-canny-posts', async () => {
            return deps.cannyProvider.getPosts(accessToken, {
              limit: fullSync ? 500 : 100,
            });
          });

          for (const post of posts) {
            const formatted = deps.cannyProvider.formatPostAsFeedback(post);
            const feedback = await step.run(`sync-canny-${post.id}`, async () => {
              return deps.feedbackService.syncFeedback({
                organizationId,
                sourceType: 'canny',
                ...formatted,
              });
            });
            feedbackIds.push(feedback.id);
            syncedCount++;
          }
          break;
        }

        case 'intercom': {
          const conversations = await step.run('fetch-intercom-conversations', async () => {
            return deps.intercomProvider.getConversations(accessToken, {
              limit: fullSync ? 200 : 50,
            });
          });

          for (const conv of conversations) {
            const messages = await step.run(`fetch-intercom-messages-${conv.id}`, async () => {
              return deps.intercomProvider.getConversationMessages(conv.id, accessToken);
            });

            const formatted = deps.intercomProvider.formatConversationAsFeedback(conv, messages);

            const feedback = await step.run(`sync-intercom-${conv.id}`, async () => {
              return deps.feedbackService.syncFeedback({
                organizationId,
                sourceType: 'intercom',
                sourceUrl: undefined, // Intercom doesn't provide direct URLs
                ...formatted,
              });
            });
            feedbackIds.push(feedback.id);
            syncedCount++;
          }
          break;
        }

        default:
          throw new Error(`Unsupported provider: ${integration.providerType}`);
      }

      // Step 3: Update sync status
      await step.run('update-sync-status', async () => {
        await deps.integrationsService.updateSyncStatus(
          integrationId,
          'active',
          undefined,
          syncedCount,
        );
      });

      // Step 4: Trigger batch processing if we synced any feedback
      if (feedbackIds.length > 0) {
        await step.sendEvent('process-synced-feedback', {
          name: 'feedback/batch-process',
          data: {
            feedbackIds,
            organizationId,
          },
        });
      }

      return {
        success: true,
        integrationId,
        syncedCount,
        feedbackIds,
      };
    },
  );
}

/**
 * Workflow: Scheduled sync for all active integrations
 * Runs periodically to keep feedback up to date
 */
export function createScheduledIntegrationSyncWorkflow(_deps: IntegrationSyncDependencies) {
  return inngest.createFunction(
    {
      id: 'scheduled-integration-sync',
      name: 'Scheduled Integration Sync',
    },
    // Run every 6 hours
    { cron: '0 */6 * * *' },
    async ({ step }: { step: InngestStep }) => {
      // Get all active integrations
      // This would be a proper query in production
      const integrations: Array<{ id: string; organizationId: string }> = [];

      for (const integration of integrations) {
        await step.sendEvent(`sync-${integration.id}`, {
          name: 'integration/sync',
          data: {
            integrationId: integration.id,
            organizationId: integration.organizationId,
            fullSync: false,
          },
        });
      }

      return {
        success: true,
        integrationsQueued: integrations.length,
      };
    },
  );
}
