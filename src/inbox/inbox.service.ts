import { Injectable, Logger } from '@nestjs/common';
import { count, eq, and, desc, inArray } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { userNotifications } from '@/database/schema';
import type {
  CreateNotificationInput,
  ListNotificationsInput,
  InboxNotificationResponse,
} from './inbox.types';
import { formatNotificationResponse } from './inbox.types';

const PG_FK_VIOLATION = '23503';

@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  private extractPgErrorCode(error: unknown): string | undefined {
    let current: unknown = error;
    while (current) {
      const err = current as { code?: string; cause?: unknown };
      if (typeof err?.code === 'string') return err.code;
      current = err?.cause;
    }
    return undefined;
  }

  async create(
    input: CreateNotificationInput,
  ): Promise<InboxNotificationResponse | null> {
    const db = this.drizzle.db;

    try {
      const [notification] = await db
        .insert(userNotifications)
        .values({
          userId: input.userId,
          organizationId: input.organizationId,
          type: input.type,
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

      return formatNotificationResponse(notification);
    } catch (error: unknown) {
      const pgCode = this.extractPgErrorCode(error);
      if (pgCode === PG_FK_VIOLATION) {
        this.logger.warn(
          `Skipping notification for non-existent user/org: userId=${input.userId}, orgId=${input.organizationId}`,
        );
        return null;
      }
      throw error;
    }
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
