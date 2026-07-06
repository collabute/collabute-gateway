import type { ReactElement } from 'react';
import type { EmailSendEventData } from './email-sender.worker';

export type TransactionalEmailKind =
  | 'ROLE_CHANGED'
  | 'MEMBER_REMOVED'
  | 'SUBSCRIPTION_CHANGED'
  | 'PAYMENT_FAILED'
  | 'TRIAL_ENDING';

export type TransactionalTemplate = (
  data: EmailSendEventData,
  preferenceUrl: string,
) => { subject: string; react: ReactElement };

export const TRANSACTIONAL_TEMPLATES: Partial<Record<TransactionalEmailKind, TransactionalTemplate>> = {
  // Populated incrementally: Task 2 adds ROLE_CHANGED and MEMBER_REMOVED,
  // Task 3 adds SUBSCRIPTION_CHANGED, PAYMENT_FAILED, and TRIAL_ENDING.
};
