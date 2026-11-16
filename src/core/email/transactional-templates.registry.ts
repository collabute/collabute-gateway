import type { ReactElement } from 'react';
import type { EmailSendEventData } from './email-sender.worker';
import {
  ScheduleRunEmail,
  scheduleRunSubject,
} from './templates/schedule-run';
import { FounderNoteEmail } from './templates/founder-note';
import { SimpleNotificationEmail } from './templates/simple-notification';

export type TransactionalEmailKind =
  | 'ROLE_CHANGED'
  | 'MEMBER_REMOVED'
  | 'SUBSCRIPTION_CHANGED'
  | 'PAYMENT_FAILED'
  | 'TRIAL_ENDING'
  | 'SCHEDULE_RUN'
  | 'SCHEDULE_RUN_FAILED'
  | 'LIFECYCLE_NUDGE'
  | 'NEW_USER_REGISTERED'
  | 'FOUNDER_NOTE';

export type TransactionalTemplate = (
  data: EmailSendEventData,
  preferenceUrl: string | undefined,
) => { subject: string; react: ReactElement };

// Account/billing kinds render heading + description with no action button
// (none of those events has a natural deep link). Lifecycle nudges use a
// dedicated template so they can include a CTA.
const simpleTransactionalTemplate: TransactionalTemplate = (data, preferenceUrl) => ({
  subject: data.title,
  react: SimpleNotificationEmail({
    heading: data.title,
    description: data.description,
    preferenceUrl,
  }),
});

const metadataString = (data: EmailSendEventData, key: string): string | undefined => {
  const value = data.metadata?.[key];
  return typeof value === 'string' && value.trim() ? value : undefined;
};

const scheduleRunTemplate = (failed: boolean): TransactionalTemplate => (data, preferenceUrl) => {
  const props = {
    heading: data.title,
    description: data.description,
    actionUrl: data.actionUrl,
    failed,
    scheduleName: metadataString(data, 'scheduleName'),
    timezone: metadataString(data, 'timezone'),
    sentAt: metadataString(data, 'sentAt'),
    recurring: data.metadata?.recurring === true,
    preferenceUrl,
  };
  return { subject: scheduleRunSubject(props), react: ScheduleRunEmail(props) };
};

export const TRANSACTIONAL_TEMPLATES: Partial<Record<TransactionalEmailKind, TransactionalTemplate>> = {
  // Populated incrementally: Task 2 added ROLE_CHANGED and MEMBER_REMOVED,
  // Task 3 added SUBSCRIPTION_CHANGED, Task 4 adds PAYMENT_FAILED and
  // TRIAL_ENDING (all 5 TransactionalEmailKind values now registered).
  ROLE_CHANGED: simpleTransactionalTemplate,
  MEMBER_REMOVED: simpleTransactionalTemplate,
  SUBSCRIPTION_CHANGED: simpleTransactionalTemplate,
  PAYMENT_FAILED: simpleTransactionalTemplate,
  TRIAL_ENDING: simpleTransactionalTemplate,
  SCHEDULE_RUN: scheduleRunTemplate(false),
  SCHEDULE_RUN_FAILED: scheduleRunTemplate(true),
  NEW_USER_REGISTERED: simpleTransactionalTemplate,
  FOUNDER_NOTE: (data) => ({
    subject: data.title,
    react: FounderNoteEmail({ body: data.description ?? '' }),
  }),
  LIFECYCLE_NUDGE: (data, preferenceUrl) => ({
    subject: data.title,
    react: SimpleNotificationEmail({
      heading: data.title,
      description: data.description,
      actionUrl: data.actionUrl,
      actionLabel:
        typeof data.metadata?.actionLabel === 'string' ? data.metadata.actionLabel : 'Open Collabute',
      preferenceUrl,
    }),
  }),
};
