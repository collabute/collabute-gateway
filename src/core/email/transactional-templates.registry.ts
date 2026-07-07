import type { ReactElement } from 'react';
import type { EmailSendEventData } from './email-sender.worker';
import { RoleChangedEmail } from './templates/role-changed';
import { MemberRemovedEmail } from './templates/member-removed';
import { SubscriptionChangedEmail } from './templates/subscription-changed';
import { PaymentFailedEmail } from './templates/payment-failed';
import { TrialEndingEmail } from './templates/trial-ending';

export type TransactionalEmailKind =
  | 'ROLE_CHANGED'
  | 'MEMBER_REMOVED'
  | 'SUBSCRIPTION_CHANGED'
  | 'PAYMENT_FAILED'
  | 'TRIAL_ENDING';

export type TransactionalTemplate = (
  data: EmailSendEventData,
  preferenceUrl: string | undefined,
) => { subject: string; react: ReactElement };

export const TRANSACTIONAL_TEMPLATES: Partial<Record<TransactionalEmailKind, TransactionalTemplate>> = {
  // Populated incrementally: Task 2 added ROLE_CHANGED and MEMBER_REMOVED,
  // Task 3 added SUBSCRIPTION_CHANGED, Task 4 adds PAYMENT_FAILED and
  // TRIAL_ENDING (all 5 TransactionalEmailKind values now registered).
  ROLE_CHANGED: (data, preferenceUrl) => ({
    subject: data.title,
    react: RoleChangedEmail({
      heading: data.title,
      description: data.description,
      preferenceUrl,
    }),
  }),
  MEMBER_REMOVED: (data, preferenceUrl) => ({
    subject: data.title,
    react: MemberRemovedEmail({
      heading: data.title,
      description: data.description,
      preferenceUrl,
    }),
  }),
  SUBSCRIPTION_CHANGED: (data, preferenceUrl) => ({
    subject: data.title,
    react: SubscriptionChangedEmail({
      heading: data.title,
      description: data.description,
      preferenceUrl,
    }),
  }),
  PAYMENT_FAILED: (data, preferenceUrl) => ({
    subject: data.title,
    react: PaymentFailedEmail({
      heading: data.title,
      description: data.description,
      preferenceUrl,
    }),
  }),
  TRIAL_ENDING: (data, preferenceUrl) => ({
    subject: data.title,
    react: TrialEndingEmail({
      heading: data.title,
      description: data.description,
      preferenceUrl,
    }),
  }),
};
