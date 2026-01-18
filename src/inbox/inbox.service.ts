import { Injectable, Logger } from '@nestjs/common';
import { eq, and, desc, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { userNotifications } from '@/database/schema';
import type {
  CreateNotificationInput,
  ListNotificationsInput,
  InboxNotificationResponse,
} from './inbox.types';
import { formatNotificationResponse } from './inbox.types';

@Injectable()
export class InboxService {
  private readonly logger = new Logger(InboxService.name);

  constructor(private readonly drizzle: DrizzleService) {}

  async create(input: CreateNotificationInput): Promise<InboxNotificationResponse> {
    const db = this.drizzle.db;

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
      .select({ count: sql<number>`count(*)::int` })
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.userId, userId),
          eq(userNotifications.read, false),
        ),
      );

    return result?.count ?? 0;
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
        and(
          eq(userNotifications.userId, userId),
          sql`${userNotifications.id} = ANY(${notificationIds})`,
        ),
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
      .where(
        and(
          eq(userNotifications.userId, userId),
          eq(userNotifications.read, false),
        ),
      );

    const count = result.rowCount ?? 0;
    this.logger.log(`Marked all ${count} notifications as read for user ${userId}`);

    return count;
  }

  async getById(
    notificationId: string,
    userId: string,
  ): Promise<InboxNotificationResponse | null> {
    const db = this.drizzle.db;

    const [notification] = await db
      .select()
      .from(userNotifications)
      .where(
        and(
          eq(userNotifications.id, notificationId),
          eq(userNotifications.userId, userId),
        ),
      )
      .limit(1);

    if (!notification) return null;

    return formatNotificationResponse(notification);
  }

  async delete(notificationId: string, userId: string): Promise<boolean> {
    const db = this.drizzle.db;

    const result = await db
      .delete(userNotifications)
      .where(
        and(
          eq(userNotifications.id, notificationId),
          eq(userNotifications.userId, userId),
        ),
      )
      .returning({ id: userNotifications.id });

    return result.length > 0;
  }
}
