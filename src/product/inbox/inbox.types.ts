import { z } from 'zod';
import type {
  UserNotificationType,
  NotificationSourceType,
  UserNotification,
  NotificationCategory,
} from '@/database/schema';

export interface InboxNotificationResponse {
  id: string;
  title: string;
  description: string | null;
  type: UserNotificationType;
  category: NotificationCategory | null;
  sourceType: NotificationSourceType | null;
  sourceId: string | null;
  actionUrl: string | null;
  read: boolean;
  createdAt: string;
  metadata: Record<string, unknown> | null;
}

export interface CreateNotificationInput {
  userId: string;
  organizationId: string;
  type: UserNotificationType;
  category?: NotificationCategory;
  title: string;
  description?: string;
  sourceType?: NotificationSourceType;
  sourceId?: string;
  actionUrl?: string;
  metadata?: Record<string, unknown>;
}

export interface ListNotificationsInput {
  userId: string;
  unreadOnly?: boolean;
  limit?: number;
  offset?: number;
}

export const markReadSchema = z.object({
  notificationIds: z.array(z.string()).min(1),
});

export type MarkReadDto = z.infer<typeof markReadSchema>;

export const createNotificationSchema = z.object({
  userId: z.string(),
  organizationId: z.string(),
  type: z.enum([
    'TASK_APPROVED',
    'TASK_UPDATED',
    'TASK_CREATED',
    'MEETING_COMPLETED',
    'TRANSCRIPT_READY',
    'SYNC_COMPLETED',
    'MEETING_STARTING_SOON',
    'ACTION_ITEM_DETECTED',
    'TASK_COMMENTED',
    'TASK_DUE_SOON',
    'TASK_OVERDUE',
  ]),
  category: z
    .enum(['MEETING_SUMMARY', 'TICKET_UPDATE', 'BLOCKER_ALERT'])
    .optional(),
  title: z.string(),
  description: z.string().optional(),
  sourceType: z.enum(['MEETING', 'EXTERNAL_TASK', 'SYSTEM']).optional(),
  sourceId: z.string().optional(),
  actionUrl: z.string().optional(),
  metadata: z.record(z.unknown()).optional(),
});

export type CreateNotificationDto = z.infer<typeof createNotificationSchema>;

export function formatNotificationResponse(
  notification: UserNotification,
): InboxNotificationResponse {
  return {
    id: notification.id,
    title: notification.title,
    description: notification.description,
    type: notification.type,
    category: (notification.category as NotificationCategory | null) ?? null,
    sourceType: notification.sourceType,
    sourceId: notification.sourceId,
    actionUrl: notification.actionUrl,
    read: notification.read,
    createdAt: notification.createdAt.toISOString(),
    metadata: notification.metadata,
  };
}
