import { inngest } from '../inngest.client';
import { FOUNDER_OUTREACH_EVENT, type InngestStep } from '../inngest.types';
import type { FounderOutreachService } from '@/core/email/founder-outreach.service';

export interface FounderOutreachWorkflowDependencies {
  founderOutreach: FounderOutreachService;
}

/**
 * Founder note to every new user 10 minutes after signup, and one follow-up
 * 3 days later only if they haven't used Collabute in the meantime. Both go
 * through the notification email pipeline, which dedupes per user.
 */
export function createFounderOutreachWorkflow(deps: FounderOutreachWorkflowDependencies) {
  return inngest.createFunction(
    {
      id: 'founder-outreach',
      name: 'Founder Outreach Emails',
      retries: 3,
    },
    { event: FOUNDER_OUTREACH_EVENT },
    async ({
      event,
      step,
    }: {
      event: { name: typeof FOUNDER_OUTREACH_EVENT; data: { userId: string } };
      step: InngestStep;
    }) => {
      const { userId } = event.data;

      await step.sleep('wait-before-welcome', '10m');
      const welcome = await step.run('build-welcome', () =>
        deps.founderOutreach.buildWelcome(userId),
      );
      if ('skipped' in welcome) return { welcome: welcome.skipped };
      await step.sendEvent('send-welcome', {
        name: 'notification/email.send',
        data: { ...welcome.email },
      });

      await step.sleep('wait-before-follow-up', '3d');
      const followUp = await step.run('build-follow-up', () =>
        deps.founderOutreach.buildFollowUp(userId),
      );
      if ('skipped' in followUp) return { welcome: 'sent', followUp: followUp.skipped };
      await step.sendEvent('send-follow-up', {
        name: 'notification/email.send',
        data: { ...followUp.email },
      });

      return { welcome: 'sent', followUp: 'sent' };
    },
  );
}
