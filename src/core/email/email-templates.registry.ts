import type { ReactElement } from 'react';
import type { UserNotificationType } from '@/database/schema';
import { TranscriptReadyEmail } from './templates/transcript-ready';
import { MeetingCompletedEmail } from './templates/meeting-completed';
import { MeetingStartingSoonEmail } from './templates/meeting-starting-soon';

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
};
