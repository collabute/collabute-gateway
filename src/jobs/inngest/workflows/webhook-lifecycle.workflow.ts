import { inngest } from '../inngest.client';
import type { InngestStep } from '../inngest.types';
import type { DrizzleService } from '@/database/drizzle.service';
import type { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import type { WebhookRegistrationService } from '@/core/common/services/webhook-registration.service';
import { and, eq, isNotNull } from 'drizzle-orm';
import { taskProviderConnections } from '@/database/schema';

export interface WebhookLifecycleDependencies {
  drizzle: DrizzleService;
  tokenEncryption: TokenEncryptionService;
  webhookRegistration: WebhookRegistrationService;
  appUrl: string;
}

/**
 * Jira webhooks expire after 30 days.
 * This cron job refreshes all active Jira webhooks every 7 days.
 */
export function createJiraWebhookRefreshWorkflow(deps: WebhookLifecycleDependencies) {
  return inngest.createFunction(
    {
      id: 'jira-webhook-refresh',
      name: 'Refresh Jira Webhooks',
      retries: 2,
    },
    { cron: '0 3 */7 * *' }, // Every 7 days at 3 AM
    async ({ step }: { step: InngestStep }) => {
      const connections = await step.run('get-jira-connections', async () => {
        return deps.drizzle.db
          .select({
            id: taskProviderConnections.id,
            webhookId: taskProviderConnections.webhookId,
            accessToken: taskProviderConnections.accessToken,
            providerWorkspaceId: taskProviderConnections.providerWorkspaceId,
          })
          .from(taskProviderConnections)
          .where(
            and(
              eq(taskProviderConnections.providerType, 'JIRA'),
              eq(taskProviderConnections.syncEnabled, true),
              isNotNull(taskProviderConnections.webhookId),
            ),
          );
      });

      const results: Array<{ success: boolean }> = [];

      for (const conn of connections) {
        if (!conn.webhookId || !conn.accessToken || !conn.providerWorkspaceId) continue;

        const result = await step.run(`refresh-${conn.id}`, async () => {
          try {
            const token = deps.tokenEncryption.decrypt(conn.accessToken!);
            await deps.webhookRegistration.refreshJiraWebhooks(
              token,
              conn.providerWorkspaceId!,
              [conn.webhookId!],
            );
            return { success: true };
          } catch {
            return { success: false };
          }
        });
        results.push(result);
      }

      const refreshed = results.filter((r) => r.success).length;
      const failed = results.filter((r) => !r.success).length;

      return { refreshed, failed, total: connections.length };
    },
  );
}

/**
 * Retry failed webhook registrations.
 * Triggered by OAuth services when initial registration fails.
 */
export function createWebhookRegistrationRetryWorkflow(deps: WebhookLifecycleDependencies) {
  return inngest.createFunction(
    {
      id: 'webhook-registration-retry',
      name: 'Retry Webhook Registration',
      retries: 3,
    },
    { event: 'webhook/registration-retry' },
    async ({
      event,
      step,
    }: {
      event: { name: 'webhook/registration-retry'; data: { organizationId: string; providerType: 'LINEAR' | 'JIRA' } };
      step: InngestStep;
    }) => {
      const { organizationId, providerType } = event.data;

      const connection = await step.run('get-connection', async () => {
        const [conn] = await deps.drizzle.db
          .select()
          .from(taskProviderConnections)
          .where(
            and(
              eq(taskProviderConnections.organizationId, organizationId),
              eq(taskProviderConnections.providerType, providerType),
            ),
          )
          .limit(1);
        return conn ?? null;
      });

      if (!connection?.accessToken) {
        return { success: false, reason: 'No connection found' };
      }

      // Skip if webhook already registered
      if (connection.webhookId) {
        return { success: true, reason: 'Webhook already exists' };
      }

      if (providerType === 'JIRA' && !connection.providerWorkspaceId) {
        return { success: false, reason: 'No Jira cloud ID on connection' };
      }

      const result = await step.run('register-webhook', async () => {
        const token = deps.tokenEncryption.decrypt(connection.accessToken!);
        const webhookUrl = `${deps.appUrl}/api/webhooks/${providerType.toLowerCase()}`;

        if (providerType === 'LINEAR') {
          return deps.webhookRegistration.registerLinearWebhook(token, {
            webhookUrl,
            allPublicTeams: true,
            resourceTypes: ['Issue', 'Comment'],
          });
        }

        // JIRA
        const jiraResult = await deps.webhookRegistration.registerJiraWebhook(
          token,
          connection.providerWorkspaceId!,
          {
            webhookUrl,
            jqlFilter: 'project IS NOT EMPTY',
            events: [
              'jira:issue_created',
              'jira:issue_updated',
              'jira:issue_deleted',
              'comment_created',
              'comment_updated',
              'comment_deleted',
            ],
          },
        );
        return { webhookId: String(jiraResult.webhookId), secret: '' };
      });

      await step.run('save-webhook-id', async () => {
        await deps.drizzle.db
          .update(taskProviderConnections)
          .set({
            webhookId: 'webhookId' in result ? result.webhookId : String(result),
            ...('secret' in result && result.secret ? { webhookSecret: result.secret } : {}),
          })
          .where(eq(taskProviderConnections.id, connection.id));
      });

      return { success: true, webhookId: 'webhookId' in result ? result.webhookId : null };
    },
  );
}
