import type { FailureEventArgs } from 'inngest';
import { inngest } from '../inngest.client';
import type { EmailSenderWorker, EmailSendEventData } from '@/core/email/email-sender.worker';

export interface EmailSendWorkflowDependencies {
  sender: EmailSenderWorker;
}

type EmailSendEvent = { name: 'notification/email.send'; data: EmailSendEventData };

export function createEmailSendWorkflow(deps: EmailSendWorkflowDependencies) {
  return inngest.createFunction(
    {
      id: 'notification-email-send',
      name: 'Send Notification Email',
      retries: 3,
      onFailure: async ({ event, error }: FailureEventArgs<EmailSendEvent>) => {
        // Inngest's failure payload nests the ORIGINAL triggering event two
        // levels deep: `event` here is the internal FunctionFailed payload,
        // whose `data.event` is the original `{name, data}` we sent.
        await deps.sender.markSendFailed(event.data.event.data.dedupeKey, error.message);
      },
    },
    { event: 'notification/email.send' },
    async ({
      event,
      step,
    }: {
      event: EmailSendEvent;
      step: { run: <T>(name: string, fn: () => Promise<T>) => Promise<T> };
    }) => {
      // Check sender availability BEFORE claiming the dedupe slot: if
      // RESEND_API_KEY isn't configured, claiming first would permanently
      // burn the dedupe key for an email that was never actually sent,
      // making it unrecoverable once the misconfiguration is fixed.
      if (!deps.sender.isSenderConfigured()) {
        return { skipped: 'sender_not_configured' };
      }

      const claim = await step.run('claim-dedupe-slot', () => deps.sender.claimDedupeSlot(event.data));

      if (!claim.claimed || !claim.logId) {
        return { skipped: true };
      }

      await step.run('send-email', () => deps.sender.renderAndSend(event.data, claim.logId!));

      return { sent: true };
    },
  );
}
