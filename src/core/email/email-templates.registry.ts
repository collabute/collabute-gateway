import type { ReactElement } from 'react';
import type { UserNotificationType } from '@/database/schema';
import { TranscriptReadyEmail } from './templates/transcript-ready';
import { MeetingCompletedEmail } from './templates/meeting-completed';
import { MeetingStartingSoonEmail } from './templates/meeting-starting-soon';
import { ActionItemDetectedEmail } from './templates/action-item-detected';
import { SimpleNotificationEmail } from './templates/simple-notification';

export interface NotificationEmailInput {
  userId: string;
  organizationId?: string;
  type: UserNotificationType;
  category?: string;
  title: string;
  description?: string;
  actionUrl?: string;
  sourceId?: string;
  metadata?: Record<string, unknown>;
}

export type EmailTemplate = (
  input: NotificationEmailInput,
  preferenceUrl: string | undefined,
) => { subject: string; react: ReactElement };

// TASK_* and INTEGRATION_* notifications all render the same heading +
// description + optional CTA layout, differing only in the button's label
// -- share one closure factory over SimpleNotificationEmail instead of a
// template file + closure per type.
function simpleNotificationTemplate(actionLabel: string): EmailTemplate {
  return (input, preferenceUrl) => ({
    subject: input.title,
    react: SimpleNotificationEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      actionLabel,
      preferenceUrl,
    }),
  });
}

export const EMAIL_TEMPLATES: Partial<Record<UserNotificationType, EmailTemplate>> = {
  TRANSCRIPT_READY: (input, preferenceUrl) => ({
    subject: `Transcript ready: ${input.title}`,
    react: TranscriptReadyEmail({
      meetingTitle: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  MEETING_COMPLETED: (input, preferenceUrl) => ({
    subject: `Meeting wrapped up: ${input.title}`,
    react: MeetingCompletedEmail({
      meetingTitle: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  MEETING_STARTING_SOON: (input, preferenceUrl) => ({
    subject: input.title,
    react: MeetingStartingSoonEmail({
      heading: input.title,
      description: input.description,
      preferenceUrl,
    }),
  }),
  ACTION_ITEM_DETECTED: (input, preferenceUrl) => {
    const rawActions = input.metadata?.actions;
    const actions = Array.isArray(rawActions)
      ? rawActions
          .filter(
            (item): item is { title: string; quote?: string } =>
              typeof item === 'object' &&
              item !== null &&
              typeof (item as { title?: unknown }).title === 'string',
          )
          .map((item) => ({ title: item.title, quote: item.quote }))
      : [];

    return {
      subject: input.title,
      react: ActionItemDetectedEmail({
        heading: input.title,
        actions,
        actionUrl: input.actionUrl,
        preferenceUrl,
      }),
    };
  },
  TASK_CREATED: simpleNotificationTemplate('View task'),
  TASK_UPDATED: simpleNotificationTemplate('View task'),
  TASK_APPROVED: simpleNotificationTemplate('View task'),
  TASK_COMMENTED: simpleNotificationTemplate('View task'),
  TASK_DUE_SOON: simpleNotificationTemplate('View task'),
  TASK_OVERDUE: simpleNotificationTemplate('View task'),
  INTEGRATION_CONNECTED: simpleNotificationTemplate('Manage integrations'),
  INTEGRATION_DISCONNECTED: simpleNotificationTemplate('Manage integrations'),
  UPGRADE_REQUESTED: simpleNotificationTemplate('Review billing'),
};
