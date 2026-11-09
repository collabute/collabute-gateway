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
import {
  agentMessageActionUrlSchema,
  agentMessageBodySchema,
  agentMessageMetadataSchema,
  agentMessageTitleSchema,
} from './agent-message';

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

export const createNotificationSchema = z
  .object({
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
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.type !== 'AGENT_MESSAGE') return;
    const checks = [
      ['title', agentMessageTitleSchema, data.title],
      ['description', agentMessageBodySchema.optional(), data.description],
      ['actionUrl', agentMessageActionUrlSchema.optional(), data.actionUrl],
      ['metadata', agentMessageMetadataSchema, data.metadata],
    ] as const;
    for (const [field, schema, value] of checks) {
      const result = schema.safeParse(value);
      if (!result.success) {
        for (const issue of result.error.issues) {
          ctx.addIssue({ ...issue, path: [field, ...issue.path] });
        }
      }
    }
    if (data.sourceType && data.sourceType !== 'AGENT') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['sourceType'],
        message: 'AGENT_MESSAGE notifications must have sourceType AGENT',
      });
    }
    if (data.category && data.category !== 'AGENT_MESSAGES') {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['category'],
        message: 'AGENT_MESSAGE notifications must have category AGENT_MESSAGES',
      });
    }
  })
  .transform((data, ctx) => {
    if (data.type !== 'AGENT_MESSAGE') return data;
    // Zod 4 still runs this when the only issues are unrecognized keys (an
    // extra key in metadata or metadata.agent, which superRefine reported),
    // so never throw here: a throw escapes safeParse as a ZodError, and the
    // internal endpoint answered 500 instead of 400. Just stop.
    const description = agentMessageBodySchema.optional().safeParse(data.description);
    const metadata = agentMessageMetadataSchema.safeParse(data.metadata);
    if (!description.success || !metadata.success) {
      ctx.addIssue({ code: 'custom', message: 'Invalid AGENT_MESSAGE notification' });
      return z.NEVER;
    }
    // Same normalisation notify.user applies, so both paths store identical rows.
    return {
      ...data,
      title: data.title.trim(),
      description: description.data,
      actionUrl: data.actionUrl?.trim(),
      category: 'AGENT_MESSAGES' as const,
      sourceType: 'AGENT' as const,
      metadata: metadata.data,
    };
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
