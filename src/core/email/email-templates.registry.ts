import type { ReactElement } from 'react';
import type { UserNotificationType } from '@/database/schema';
import { TranscriptReadyEmail } from './templates/transcript-ready';

export interface NotificationEmailInput {
  userId: string;
  organizationId?: string;
  type: UserNotificationType;
  category?: string;
  title: string;
  description?: string;
  actionUrl?: string;
  sourceId?: string;
}

export type EmailTemplate = (
  input: NotificationEmailInput,
  preferenceUrl: string,
) => { subject: string; react: ReactElement };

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
};
