import type { ReactElement } from 'react';
import type { UserNotificationType } from '@/database/schema';
import { TranscriptReadyEmail } from './templates/transcript-ready';
import { MeetingCompletedEmail } from './templates/meeting-completed';
import { MeetingStartingSoonEmail } from './templates/meeting-starting-soon';
import { ActionItemDetectedEmail } from './templates/action-item-detected';
import { TaskUpdateEmail } from './templates/task-update';
import { IntegrationEmail } from './templates/integration-email';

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
              typeof item === 'object' && item !== null && typeof (item as { title?: unknown }).title === 'string',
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
  TASK_CREATED: (input, preferenceUrl) => ({
    subject: input.title,
    react: TaskUpdateEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  TASK_UPDATED: (input, preferenceUrl) => ({
    subject: input.title,
    react: TaskUpdateEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  TASK_APPROVED: (input, preferenceUrl) => ({
    subject: input.title,
    react: TaskUpdateEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  TASK_COMMENTED: (input, preferenceUrl) => ({
    subject: input.title,
    react: TaskUpdateEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  TASK_DUE_SOON: (input, preferenceUrl) => ({
    subject: input.title,
    react: TaskUpdateEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  TASK_OVERDUE: (input, preferenceUrl) => ({
    subject: input.title,
    react: TaskUpdateEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  INTEGRATION_CONNECTED: (input, preferenceUrl) => ({
    subject: input.title,
    react: IntegrationEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
  INTEGRATION_DISCONNECTED: (input, preferenceUrl) => ({
    subject: input.title,
    react: IntegrationEmail({
      heading: input.title,
      description: input.description,
      actionUrl: input.actionUrl,
      preferenceUrl,
    }),
  }),
};
