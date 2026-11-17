import type { EmailAnalyticsService } from '@/core/email/analytics/email-analytics.service';
import { inngest } from '../inngest.client';
import type { InngestStep } from '../inngest.types';

export const EMAIL_BODY_PURGE_CRON = '17 3 * * *';

export interface EmailBodyPurgeWorkflowDependencies {
  analytics: Pick<EmailAnalyticsService, 'purgeExpiredBodies'>;
}

/** Daily: deletes rendered email HTML older than its 30-day retention. */
export function createEmailBodyPurgeWorkflow(deps: EmailBodyPurgeWorkflowDependencies) {
  return inngest.createFunction(
    {
      id: 'email-body-purge',
      name: 'Purge expired email HTML',
      retries: 3,
      concurrency: { limit: 1 },
    },
    { cron: EMAIL_BODY_PURGE_CRON },
    async ({ step }: { step: InngestStep }) => {
      const purged = await step.run('purge-expired-bodies', () => deps.analytics.purgeExpiredBodies());
      return { purged };
    },
  );
}
