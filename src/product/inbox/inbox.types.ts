import { z } from 'zod';
import {
  userNotificationTypeEnum,
  notificationSourceTypeEnum,
  NOTIFICATION_CATEGORIES,
  type UserNotificationType,
  type NotificationSourceType,
  type UserNotification,
  type NotificationCategory,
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
  // Derived from the schema enums (rather than hand-copied) so this can
  // never silently drift from `src/database/schema/enums.ts` again.
  type: z.enum(userNotificationTypeEnum.enumValues),
  category: z.enum(NOTIFICATION_CATEGORIES).optional(),
  title: z.string(),
  description: z.string().optional(),
  sourceType: z.enum(notificationSourceTypeEnum.enumValues).optional(),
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
