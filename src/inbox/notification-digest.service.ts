import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { notificationDigestQueue, type NotificationDigestQueueItem } from '@/database/schema';
import { InboxService } from './inbox.service';

@Injectable()
export class NotificationDigestService {
  private readonly logger = new Logger(NotificationDigestService.name);
  private running = false;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly inboxService: InboxService,
  ) {}

  @Cron(CronExpression.EVERY_HOUR)
  async deliverHourlyDigests(): Promise<void> {
    if (this.running) return;
    this.running = true;

    try {
      const pending = await this.drizzle.db
        .select()
        .from(notificationDigestQueue)
        .where(isNull(notificationDigestQueue.deliveredAt));

      const groups = groupDigestItems(pending);
      for (const items of groups.values()) {
        await this.deliverGroup(items);
      }
    } catch (error) {
      this.logger.error('Failed to deliver notification digests', error);
    } finally {
      this.running = false;
    }
  }

  private async deliverGroup(items: NotificationDigestQueueItem[]): Promise<void> {
    const first = items[0];
    if (!first) return;

    const title = buildDigestTitle(first.category, items.length);
    const description = items
      .slice(0, 3)
      .map((item) => item.title)
      .join(' • ');

    const notification = await this.inboxService.createImmediateDigestNotification({
      userId: first.userId,
      organizationId: first.organizationId,
      category: first.category,
      title,
      description,
      metadata: {
        digest: true,
        category: first.category,
        count: items.length,
        itemIds: items.map((item) => item.id),
        sources: items.map((item) => ({
          type: item.type,
          sourceType: item.sourceType,
          sourceId: item.sourceId,
          title: item.title,
          queuedAt: item.queuedAt.toISOString(),
        })),
      },
    });

    if (!notification) return;

    await this.drizzle.db
      .update(notificationDigestQueue)
      .set({ deliveredAt: new Date() })
      .where(
        and(
          eq(notificationDigestQueue.userId, first.userId),
          inArray(
            notificationDigestQueue.id,
            items.map((item) => item.id),
          ),
        ),
      );

    this.logger.log(
      `Delivered ${first.category} digest for user ${first.userId} with ${items.length} items`,
    );
  }
}

function groupDigestItems(items: NotificationDigestQueueItem[]) {
  const groups = new Map<string, NotificationDigestQueueItem[]>();

  for (const item of items) {
    const key = `${item.userId}:${item.organizationId}:${item.category}`;
    const group = groups.get(key);
    if (group) {
      group.push(item);
    } else {
      groups.set(key, [item]);
    }
  }

  return groups;
}

function buildDigestTitle(category: string, count: number): string {
  const itemLabel = count === 1 ? 'update' : 'updates';
  if (category === 'MEETING_SUMMARY') return `${count} meeting ${itemLabel}`;
  if (category === 'TICKET_UPDATE') return `${count} ticket ${itemLabel}`;
  if (category === 'BLOCKER_ALERT') return `${count} blocker ${itemLabel}`;
  return `${count} notification ${itemLabel}`;
}
