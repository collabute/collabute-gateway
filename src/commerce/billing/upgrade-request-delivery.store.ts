import { Injectable } from '@nestjs/common';
import { and, eq, inArray, lte, ne, or, sql } from 'drizzle-orm';
import { EmailService } from '@/core/email/email.service';
import { DrizzleService } from '@/database/drizzle.service';
import {
  billingUpgradeRequestDeliveries,
  billingUpgradeRequests,
  createId,
  userNotifications,
} from '@/database/schema';
import type { CreateNotificationInput } from '@/product/inbox/inbox.types';
import type { BillingTier } from './billing.types';

const DELIVERY_LEASE_MS = 2 * 60 * 1000;

export type UpgradeDeliveryStatus = 'PENDING' | 'PROCESSING' | 'DELIVERED' | 'FAILED';

export interface UpgradeRequestRecord {
  id: string;
  targetTier: BillingTier;
  feature: string | null;
}

export interface DeliverySummary {
  delivered: number;
  pending: number;
  processing: number;
  failed: number;
}

interface DeliveryCandidate {
  id: string;
  recipientUserId: string;
  notificationId: string;
  status: UpgradeDeliveryStatus;
  attemptCount: number;
  leaseExpiresAt: Date | null;
}

@Injectable()
export class UpgradeRequestDeliveryStore {
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly emailService: EmailService,
  ) {}

  async claimDailyRequest(input: {
    organizationId: string;
    requesterId: string;
    cooldownBucket: Date;
    targetTier: BillingTier;
    feature?: string;
  }): Promise<{ request: UpgradeRequestRecord; isNew: boolean }> {
    const [inserted] = await this.drizzle.db
      .insert(billingUpgradeRequests)
      .values(input)
      .onConflictDoNothing({
        target: [
          billingUpgradeRequests.organizationId,
          billingUpgradeRequests.requesterId,
          billingUpgradeRequests.cooldownBucket,
        ],
      })
      .returning({
        id: billingUpgradeRequests.id,
        targetTier: billingUpgradeRequests.targetTier,
        feature: billingUpgradeRequests.feature,
      });

    if (inserted) {
      return { request: this.requestRecord(inserted), isNew: true };
    }

    const [existing] = await this.drizzle.db
      .select({
        id: billingUpgradeRequests.id,
        targetTier: billingUpgradeRequests.targetTier,
        feature: billingUpgradeRequests.feature,
      })
      .from(billingUpgradeRequests)
      .where(
        and(
          eq(billingUpgradeRequests.organizationId, input.organizationId),
          eq(billingUpgradeRequests.requesterId, input.requesterId),
          eq(billingUpgradeRequests.cooldownBucket, input.cooldownBucket),
        ),
      )
      .limit(1);

    if (!existing) {
      throw new Error('Upgrade request claim conflicted but could not be reloaded');
    }
    return { request: this.requestRecord(existing), isNew: false };
  }

  async ensureRecipients(requestId: string, recipientUserIds: string[]): Promise<void> {
    if (recipientUserIds.length === 0) return;
    await this.drizzle.db
      .insert(billingUpgradeRequestDeliveries)
      .values(
        recipientUserIds.map((recipientUserId) => ({
          id: createId(),
          requestId,
          recipientUserId,
          notificationId: createId(),
        })),
      )
      .onConflictDoNothing({
        target: [
          billingUpgradeRequestDeliveries.requestId,
          billingUpgradeRequestDeliveries.recipientUserId,
        ],
      });
  }

  async resumeDeliveries(
    requestId: string,
    notificationFor: (recipientUserId: string) => CreateNotificationInput,
  ): Promise<DeliverySummary> {
    const candidates = await this.listCandidates(requestId);

    for (const candidate of candidates) {
      const claimed = await this.claimDelivery(candidate.id);
      if (!claimed) continue;

      try {
        const notification = notificationFor(claimed.recipientUserId);
        await this.ensureNotification(claimed.notificationId, notification);
        await this.emailService.sendForNotification(notification, claimed.notificationId);
        await this.markDelivered(claimed.id, claimed.attemptCount);
      } catch (error) {
        await this.markFailed(claimed.id, claimed.attemptCount, error);
      }
    }

    return this.getSummary(requestId);
  }

  private async listCandidates(requestId: string): Promise<DeliveryCandidate[]> {
    return (await this.drizzle.db
      .select({
        id: billingUpgradeRequestDeliveries.id,
        recipientUserId: billingUpgradeRequestDeliveries.recipientUserId,
        notificationId: billingUpgradeRequestDeliveries.notificationId,
        status: billingUpgradeRequestDeliveries.status,
        attemptCount: billingUpgradeRequestDeliveries.attemptCount,
        leaseExpiresAt: billingUpgradeRequestDeliveries.leaseExpiresAt,
      })
      .from(billingUpgradeRequestDeliveries)
      .where(
        and(
          eq(billingUpgradeRequestDeliveries.requestId, requestId),
          ne(billingUpgradeRequestDeliveries.status, 'DELIVERED'),
        ),
      )) as DeliveryCandidate[];
  }

  async getSummary(requestId: string): Promise<DeliverySummary> {
    const rows = await this.drizzle.db
      .select({ status: billingUpgradeRequestDeliveries.status })
      .from(billingUpgradeRequestDeliveries)
      .where(eq(billingUpgradeRequestDeliveries.requestId, requestId));

    const summary: DeliverySummary = { delivered: 0, pending: 0, processing: 0, failed: 0 };
    for (const row of rows) {
      const status = row.status.toLowerCase() as keyof DeliverySummary;
      if (status in summary) summary[status] += 1;
    }
    return summary;
  }

  private async claimDelivery(deliveryId: string): Promise<DeliveryCandidate | null> {
    const now = new Date();
    const [claimed] = await this.drizzle.db
      .update(billingUpgradeRequestDeliveries)
      .set({
        status: 'PROCESSING',
        attemptCount: sql`${billingUpgradeRequestDeliveries.attemptCount} + 1`,
        leaseExpiresAt: new Date(now.getTime() + DELIVERY_LEASE_MS),
        lastError: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(billingUpgradeRequestDeliveries.id, deliveryId),
          or(
            inArray(billingUpgradeRequestDeliveries.status, ['PENDING', 'FAILED']),
            and(
              eq(billingUpgradeRequestDeliveries.status, 'PROCESSING'),
              lte(billingUpgradeRequestDeliveries.leaseExpiresAt, now),
            ),
          ),
        ),
      )
      .returning({
        id: billingUpgradeRequestDeliveries.id,
        recipientUserId: billingUpgradeRequestDeliveries.recipientUserId,
        notificationId: billingUpgradeRequestDeliveries.notificationId,
        status: billingUpgradeRequestDeliveries.status,
        attemptCount: billingUpgradeRequestDeliveries.attemptCount,
        leaseExpiresAt: billingUpgradeRequestDeliveries.leaseExpiresAt,
      });

    return (claimed as DeliveryCandidate | undefined) ?? null;
  }

  private async ensureNotification(
    notificationId: string,
    input: CreateNotificationInput,
  ): Promise<void> {
    await this.drizzle.db
      .insert(userNotifications)
      .values({
        id: notificationId,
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
      .onConflictDoNothing({ target: userNotifications.id });
  }

  private async markDelivered(deliveryId: string, claimGeneration: number): Promise<boolean> {
    const now = new Date();
    const updated = await this.drizzle.db
      .update(billingUpgradeRequestDeliveries)
      .set({
        status: 'DELIVERED',
        deliveredAt: now,
        leaseExpiresAt: null,
        lastError: null,
        updatedAt: now,
      })
      .where(
        and(
          eq(billingUpgradeRequestDeliveries.id, deliveryId),
          eq(billingUpgradeRequestDeliveries.status, 'PROCESSING'),
          eq(billingUpgradeRequestDeliveries.attemptCount, claimGeneration),
        ),
      )
      .returning({ id: billingUpgradeRequestDeliveries.id });
    return updated.length > 0;
  }

  private async markFailed(
    deliveryId: string,
    claimGeneration: number,
    error: unknown,
  ): Promise<boolean> {
    const updated = await this.drizzle.db
      .update(billingUpgradeRequestDeliveries)
      .set({
        status: 'FAILED',
        leaseExpiresAt: null,
        lastError: errorMessage(error),
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(billingUpgradeRequestDeliveries.id, deliveryId),
          eq(billingUpgradeRequestDeliveries.status, 'PROCESSING'),
          eq(billingUpgradeRequestDeliveries.attemptCount, claimGeneration),
        ),
      )
      .returning({ id: billingUpgradeRequestDeliveries.id });
    return updated.length > 0;
  }

  private requestRecord(row: {
    id: string;
    targetTier: string;
    feature: string | null;
  }): UpgradeRequestRecord {
    return { id: row.id, targetTier: row.targetTier as BillingTier, feature: row.feature };
  }
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, 500);
}
