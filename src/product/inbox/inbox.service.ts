import { Injectable, Logger, Optional } from '@nestjs/common';
import { count, eq, and, desc, inArray } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  notificationDigestQueue,
  userNotifications,
  type UserNotificationType,
  type NotificationCategory,
} from '@/database/schema';
import { extractPgErrorCode, PG_FOREIGN_KEY_VIOLATION } from '@/database/pg-error.util';
import { PushProducerService } from '@/product/push-producer/push-producer.service';
import { EmailService } from '@/core/email/email.service';
import type {
  CreateNotificationInput,
  ListNotificationsInput,
  InboxNotificationResponse,
} from './inbox.types';
import { formatNotificationResponse } from './inbox.types';
import { NotificationPreferencesService } from './notification-preferences.service';

export type CreateNotificationResult =
  | { notification: InboxNotificationResponse }
  | { queued: true; deliveryMode: 'BATCHED' }
  | { skipped: true; reason: 'delivery_mode_off' | 'referenced_user_or_org_not_found' };

@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly preferences: NotificationPreferencesService,
    // Optional so tests don't have to wire PushProducer; when unavailable the
    // fan-out is silently skipped.
    @Optional() private readonly pushProducer?: PushProducerService,
    @Optional() private readonly emailService?: EmailService,
  ) {}

  async create(
    input: CreateNotificationInput,
  ): Promise<CreateNotificationResult> {
    const db = this.drizzle.db;

    try {
      const storedMode = input.category
        ? await this.preferences.getDeliveryMode(input.userId, input.category)
        : 'IMMEDIATE';
      // The digest would flatten agent messages into "N notification updates",
      // dropping the sender and link, so BATCHED (still accepted from the
      // preferences API) delivers them immediately.
      const deliveryMode =
        storedMode === 'BATCHED' && input.category === 'AGENT_MESSAGES' ? 'IMMEDIATE' : storedMode;

      if (deliveryMode === 'OFF') {
        this.logger.log(`Skipped notification for user ${input.userId}: ${input.category} is off`);
        return { skipped: true, reason: 'delivery_mode_off' };
      }

      if (deliveryMode === 'BATCHED') {
        await this.enqueueDigest(input);
        return { queued: true, deliveryMode };
      }

      const [notification] = await db
        .insert(userNotifications)
        .values({
          userId: input.userId,
          organizationId: input.organizationId,
          type: input.type,
          category: input.category ?? null,
          title: input.title,
          description: input.description ?? null,
          sourceType: input.sourceType ?? null,
          sourceId: input.sourceId ?? null,
          actionUrl: input.actionUrl ?? null,
          metadata: input.metadata ?? null,
        })
        .returning();

      this.logger.log(
        `Created notification ${notification.id} for user ${input.userId}: ${input.type}`,
      );

      // Fire-and-forget APNs fan-out. A push failure must never fail the inbox write.
      this.fanOutPush(notification.id, input).catch((err) => {
        this.logger.error(
          `Push fan-out failed for notification ${notification.id}: ${(err as Error).message}`,
        );
      });

      this.emailService?.sendForNotification(input, notification.id).catch((err) => {
        this.logger.error(
          `Email send failed for notification ${notification.id}: ${(err as Error).message}`,
        );
      });

      return { notification: formatNotificationResponse(notification) };
    } catch (error) {
      if (extractPgErrorCode(error) === PG_FOREIGN_KEY_VIOLATION) {
        this.logger.warn(
          `Skipped inbox notification for user ${input.userId}: FK violation (user or organization no longer exists)`,
        );
        return { skipped: true, reason: 'referenced_user_or_org_not_found' };
      }
      throw error;
    }
  }

  private async enqueueDigest(input: CreateNotificationInput): Promise<void> {
    if (!input.category) return;

    await this.drizzle.db.insert(notificationDigestQueue).values({
      userId: input.userId,
      organizationId: input.organizationId,
      category: input.category,
      type: input.type,
      title: input.title,
      description: input.description ?? null,
      sourceType: input.sourceType ?? null,
      sourceId: input.sourceId ?? null,
      actionUrl: input.actionUrl ?? null,
      metadata: input.metadata ?? null,
    });

    this.logger.log(`Queued batched notification for user ${input.userId}: ${input.category}`);
  }

  async createImmediateDigestNotification(input: {
    userId: string;
    organizationId: string;
    category: NotificationCategory;
    title: string;
    description: string;
    metadata: Record<string, unknown>;
  }): Promise<InboxNotificationResponse | null> {
    const [notification] = await this.drizzle.db
      .insert(userNotifications)
      .values({
        userId: input.userId,
        organizationId: input.organizationId,
        type: getDigestNotificationType(input.category),
        category: input.category,
        title: input.title,
        description: input.description,
        sourceType: 'SYSTEM',
        metadata: input.metadata,
      })
      .returning();

    if (!notification) return null;

    this.fanOutPush(notification.id, {
      userId: input.userId,
      organizationId: input.organizationId,
      type: notification.type,
      category: notification.category ?? undefined,
      title: input.title,
      description: input.description,
      sourceType: 'SYSTEM',
      metadata: input.metadata,
    }).catch((err) => {
      this.logger.error(
        `Push fan-out failed for digest notification ${notification.id}: ${(err as Error).message}`,
      );
    });

    return formatNotificationResponse(notification);
  }

  private async fanOutPush(
    notificationId: string,
    input: CreateNotificationInput,
  ): Promise<void> {
    if (!this.pushProducer) return;

    const userInfo: Record<string, string | number | boolean | null> = {};
    userInfo.notificationId = notificationId;
    if (input.sourceType) userInfo.sourceType = input.sourceType;
    if (input.sourceId) {
      if (input.sourceType === 'EXTERNAL_TASK') userInfo.taskId = input.sourceId;
      else if (input.sourceType === 'MEETING') userInfo.meetingId = input.sourceId;
      else userInfo.sourceId = input.sourceId;
    }
    if (input.actionUrl) userInfo.url = input.actionUrl;

    await this.pushProducer.deliver({
      userId: input.userId,
      ...pushAlert(input),
      collapseId: `inbox:${notificationId}`,
      type: 'inbox',
      userInfo,
      interruptionLevel: 'active',
    });
  }

  async list(input: ListNotificationsInput): Promise<InboxNotificationResponse[]> {
    const db = this.drizzle.db;

    const conditions = [eq(userNotifications.userId, input.userId)];

    if (input.unreadOnly) {
      conditions.push(eq(userNotifications.read, false));
    }

    const notifications = await db
      .select()
      .from(userNotifications)
      .where(and(...conditions))
      .orderBy(desc(userNotifications.createdAt))
      .limit(input.limit ?? 50)
      .offset(input.offset ?? 0);

    return notifications.map(formatNotificationResponse);
  }

  async getUnreadCount(userId: string): Promise<number> {
    const db = this.drizzle.db;

    const [result] = await db
      .select({ count: count() })
      .from(userNotifications)
      .where(and(eq(userNotifications.userId, userId), eq(userNotifications.read, false)));

    return Number(result?.count ?? 0);
  }

  async markAsRead(userId: string, notificationIds: string[]): Promise<number> {
    const db = this.drizzle.db;

    const result = await db
      .update(userNotifications)
      .set({
        read: true,
        readAt: new Date(),
      })
      .where(
        and(eq(userNotifications.userId, userId), inArray(userNotifications.id, notificationIds)),
      );

    const count = result.rowCount ?? 0;
    this.logger.log(`Marked ${count} notifications as read for user ${userId}`);

    return count;
  }

  async markAllAsRead(userId: string): Promise<number> {
    const db = this.drizzle.db;

    const result = await db
      .update(userNotifications)
      .set({
        read: true,
        readAt: new Date(),
      })
      .where(and(eq(userNotifications.userId, userId), eq(userNotifications.read, false)));

    const count = result.rowCount ?? 0;
    this.logger.log(`Marked all ${count} notifications as read for user ${userId}`);

    return count;
  }

  async getById(notificationId: string, userId: string): Promise<InboxNotificationResponse | null> {
    const db = this.drizzle.db;

    const [notification] = await db
      .select()
      .from(userNotifications)
      .where(and(eq(userNotifications.id, notificationId), eq(userNotifications.userId, userId)))
      .limit(1);

    if (!notification) return null;

    return formatNotificationResponse(notification);
  }

  async delete(notificationId: string, userId: string): Promise<boolean> {
    const db = this.drizzle.db;

    const result = await db
      .delete(userNotifications)
      .where(and(eq(userNotifications.id, notificationId), eq(userNotifications.userId, userId)))
      .returning({ id: userNotifications.id });

    return result.length > 0;
  }
}

function getDigestNotificationType(category: string): UserNotificationType {
  if (category === 'MEETING_SUMMARY') return 'MEETING_COMPLETED';
  if (category === 'TICKET_UPDATE') return 'TASK_UPDATED';
  return 'SYNC_COMPLETED';
}

/** Agent messages name their sender: the agent label is the title, its message the body. */
function pushAlert(input: CreateNotificationInput): { title: string; body: string } {
  if (input.type === 'AGENT_MESSAGE') {
    const label = agentLabelFromMetadata(input.metadata);
    if (label) return { title: label, body: input.title || input.description || ' ' };
  }
  return { title: input.title, body: input.description ?? ' ' };
}

function agentLabelFromMetadata(metadata: Record<string, unknown> | undefined): string | null {
  const agent = metadata?.agent;
  if (!agent || typeof agent !== 'object') return null;
  const label = (agent as { label?: unknown }).label;
  return typeof label === 'string' && label.trim() ? label.trim() : null;
}
