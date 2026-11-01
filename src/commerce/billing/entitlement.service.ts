import { Injectable, Logger, Optional } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { organizationUsageCounters } from '@/database/schema/billing';
import { meetingCaptureUsageEvents } from '@/database/schema/meeting-capture';
import { BillingService } from './billing.service';
import { EntitlementCacheService } from './entitlement-cache.service';
import {
  getBillingTierForTeamSize,
  getMinimumSeatQuantity,
  getRequiredTierReason,
  isBillingTierSufficient,
  isPaymentBlockedStatus,
  PLAN_LIMITS,
  type BillingEntitlement,
  type ObveeUsageSource,
  type UserEntitlement,
} from './billing.types';
import { PersonalBillingStore, type ObveeUsageResult } from './personal-billing.store';
import {
  computeUserEntitlement,
  effectivePersonalTier,
  resolveUsagePeriod,
} from './personal-entitlement';

const FREE_QUOTA = {
  meetingsLimit: 30,
  aiActionsLimit: 100,
} as const;

@Injectable()
export class EntitlementService {
  private readonly logger = new Logger(EntitlementService.name);
  private readonly personalStore: PersonalBillingStore;

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly billingService: BillingService,
    private readonly entitlementCache: EntitlementCacheService,
    @Optional() personalStore?: PersonalBillingStore,
  ) {
    this.personalStore = personalStore ?? new PersonalBillingStore(drizzle);
  }

  // -------------------------------------------------------------------------
  // Personal plans (BILLING_V2): entitlement and usage per user.
  // -------------------------------------------------------------------------

  async getUserEntitlement(userId: string): Promise<UserEntitlement> {
    return this.entitlementCache.getOrComputeUser(userId, () =>
      this.computeUserEntitlement(userId),
    );
  }

  private async computeUserEntitlement(userId: string): Promise<UserEntitlement> {
    const [billing, usage, creditSeconds] = await Promise.all([
      this.personalStore.getBilling(userId),
      this.personalStore.getUsage(userId),
      this.personalStore.getCreditSeconds(userId),
    ]);
    return computeUserEntitlement({ billing, usage, creditSeconds, now: new Date() });
  }

  async incrementUserMeetingsUsed(userId: string): Promise<void> {
    await this.incrementUserCounter(userId, 'meetings');
  }

  async incrementUserAiActionsUsed(userId: string): Promise<void> {
    await this.incrementUserCounter(userId, 'aiActions');
  }

  /**
   * Meters Obvee voice once per `eventKey`: included seconds first, then
   * purchased credits, in one transaction.
   */
  async recordObveeUsage(
    userId: string,
    eventKey: string,
    seconds: number,
    source: ObveeUsageSource,
  ): Promise<ObveeUsageResult> {
    const billing = await this.personalStore.getBilling(userId);
    const now = new Date();
    const tier = effectivePersonalTier(billing, now);
    const result = await this.personalStore.recordObveeUsage({
      userId,
      eventKey,
      seconds,
      source,
      period: resolveUsagePeriod(billing, now),
      includedSeconds: PLAN_LIMITS[tier].obveeIncludedSeconds,
    });
    if (result.recorded) this.entitlementCache.invalidateUser(userId);
    return result;
  }

  invalidateUser(userId: string): void {
    this.entitlementCache.invalidateUser(userId);
  }

  private async incrementUserCounter(
    userId: string,
    counter: 'meetings' | 'aiActions',
  ): Promise<void> {
    const billing = await this.personalStore.getBilling(userId);
    await this.personalStore.incrementCounter(
      userId,
      counter,
      resolveUsagePeriod(billing, new Date()),
    );
    // Keep limits exact at the boundary instead of TTL-stale.
    this.entitlementCache.invalidateUser(userId);
  }

  // -------------------------------------------------------------------------
  // Organization billing (BILLING_V2 off).
  // -------------------------------------------------------------------------

  async getEntitlement(organizationId: string): Promise<BillingEntitlement> {
    return this.entitlementCache.getOrCompute(organizationId, () =>
      this.computeEntitlement(organizationId),
    );
  }

  private async computeEntitlement(organizationId: string): Promise<BillingEntitlement> {
    const [billingResult, countsResult, usageResult] = await Promise.allSettled([
      this.billingService.getStatus(organizationId),
      this.billingService.getReservedTeamCounts(organizationId),
      this.getUsageCounter(organizationId),
    ]);

    if (billingResult.status === 'rejected') {
      this.logger.error(
        `Billing status unavailable for org ${organizationId}; refusing to fabricate a free entitlement: ${String(
          billingResult.reason,
        )}`,
      );
      throw billingResult.reason;
    }

    const billing = billingResult.value;
    const counts =
      countsResult.status === 'fulfilled'
        ? countsResult.value
        : {
            acceptedMemberCount: 0,
            pendingInviteCount: 0,
            billingTeamSize: 0,
          };
    const now = new Date();
    const defaultUsageWindow = this.getPeriodBounds(now);
    const usage =
      usageResult.status === 'fulfilled'
        ? usageResult.value
        : {
            periodStart: defaultUsageWindow.periodStart,
            periodEnd: defaultUsageWindow.periodEnd,
            meetingsUsed: 0,
            aiActionsUsed: 0,
            captureSessionsUsed: 0,
            captureMinutesUsed: 0,
          };

    if (countsResult.status === 'rejected') {
      this.logger.warn(
        `Billing team counts unavailable for org ${organizationId}; using zero fallback: ${String(
          countsResult.reason,
        )}`,
      );
    }
    if (usageResult.status === 'rejected') {
      this.logger.warn(
        `Usage counters unavailable for org ${organizationId}; using zero-usage fallback: ${String(
          usageResult.reason,
        )}`,
      );
    }

    // Legacy Pro remains capped at its original five included seats.
    const requiredTier =
      billing.currentTier === 'free'
        ? getBillingTierForTeamSize(counts.billingTeamSize)
        : billing.legacyPricing && counts.billingTeamSize > 5
          ? 'big_teams'
          : billing.currentTier;
    const teamPlanRestricted = !isBillingTierSufficient(billing.currentTier, requiredTier);
    const paymentRestricted = isPaymentBlockedStatus(billing.status);
    const usageRestricted =
      billing.currentTier === 'free' &&
      (usage.meetingsUsed >= FREE_QUOTA.meetingsLimit ||
        usage.aiActionsUsed >= FREE_QUOTA.aiActionsLimit);
    const reason = paymentRestricted
      ? 'PAST_DUE'
      : teamPlanRestricted
        ? getRequiredTierReason(requiredTier)
        : usageRestricted
          ? 'FREE_QUOTA_EXCEEDED'
          : undefined;
    const canUseCoreProduct = !paymentRestricted && !teamPlanRestricted && !usageRestricted;

    return {
      subscribed: billing.subscribed,
      currentTier: billing.currentTier,
      requiredTier,
      memberCount: counts.acceptedMemberCount,
      billingTeamSize: counts.billingTeamSize,
      acceptedMemberCount: counts.acceptedMemberCount,
      pendingInviteCount: counts.pendingInviteCount,
      seats: billing.legacyPricing
        ? undefined
        : {
            purchased:
              billing.currentTier === 'free'
                ? 1
                : (billing.seatQuantity ?? getMinimumSeatQuantity(billing.currentTier)),
            reserved: counts.billingTeamSize,
            minimum: getMinimumSeatQuantity(billing.currentTier),
          },
      usagePeriod: {
        periodStart: usage.periodStart.toISOString(),
        periodEnd: usage.periodEnd.toISOString(),
      },
      freeQuota: {
        meetingsLimit: FREE_QUOTA.meetingsLimit,
        aiActionsLimit: FREE_QUOTA.aiActionsLimit,
      },
      usage: {
        meetingsUsed: usage.meetingsUsed,
        aiActionsUsed: usage.aiActionsUsed,
        captureSessionsUsed: usage.captureSessionsUsed,
        captureMinutesUsed: usage.captureMinutesUsed,
      },
      capturePolicy: {
        gating: 'CORE_ENTITLEMENT',
        metering: 'METERED_UNCAPPED',
      },
      gates: {
        canRecord: canUseCoreProduct,
        canUseMeetingCapture: canUseCoreProduct,
        canUseAI: canUseCoreProduct,
        canUsePremiumIntegrations:
          !paymentRestricted && isBillingTierSufficient(billing.currentTier, 'small_teams'),
        reason:
          reason ??
          (!paymentRestricted && !isBillingTierSufficient(billing.currentTier, 'small_teams')
            ? 'PREMIUM_FEATURE_REQUIRES_PAID_PLAN'
            : undefined),
      },
      requiresPlanUpgrade: paymentRestricted || teamPlanRestricted || usageRestricted,
      requiresSubscription: paymentRestricted || teamPlanRestricted || usageRestricted,
    };
  }

  async incrementMeetingsUsed(organizationId: string): Promise<void> {
    await this.incrementUsageCounter(organizationId, 'meetings');
  }

  async incrementAiActionsUsed(organizationId: string): Promise<void> {
    await this.incrementUsageCounter(organizationId, 'aiActions');
  }

  async incrementCaptureUsage(
    organizationId: string,
    sessionId: string,
    eventKey: string,
    durationMinutes: number,
    occurredAt = new Date(),
  ): Promise<boolean> {
    const minutes = Math.max(0, Math.ceil(durationMinutes));
    const now = new Date();
    const { periodStart, periodEnd } = this.getPeriodBounds(now);
    const counted = await this.drizzle.db.transaction(async (tx) => {
      const [claim] = await tx
        .insert(meetingCaptureUsageEvents)
        .values({ organizationId, sessionId, eventKey, durationMinutes: minutes, occurredAt })
        .onConflictDoNothing({
          target: [
            meetingCaptureUsageEvents.organizationId,
            meetingCaptureUsageEvents.sessionId,
            meetingCaptureUsageEvents.eventKey,
          ],
        })
        .returning({ id: meetingCaptureUsageEvents.id });

      if (!claim) return false;

      await tx
        .insert(organizationUsageCounters)
        .values({
          organizationId,
          meetingsUsed: 0,
          aiActionsUsed: 0,
          captureSessionsUsed: 0,
          captureMinutesUsed: 0,
          periodStart,
          periodEnd,
          updatedAt: now,
        })
        .onConflictDoNothing({ target: organizationUsageCounters.organizationId });

      await tx
        .update(organizationUsageCounters)
        .set({
          captureSessionsUsed: sqlOrNumber`
            CASE
              WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN 1
              ELSE ${organizationUsageCounters.captureSessionsUsed} + 1
            END
          `,
          captureMinutesUsed: sqlOrNumber`
            CASE
              WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${minutes}
              ELSE ${organizationUsageCounters.captureMinutesUsed} + ${minutes}
            END
          `,
          periodStart: sqlOrDate`
            CASE
              WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${periodStart}
              ELSE ${organizationUsageCounters.periodStart}
            END
          `,
          periodEnd: sqlOrDate`
            CASE
              WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${periodEnd}
              ELSE ${organizationUsageCounters.periodEnd}
            END
          `,
          updatedAt: now,
        })
        .where(eq(organizationUsageCounters.organizationId, organizationId));

      return true;
    });

    if (counted) this.entitlementCache.invalidate(organizationId);
    return counted;
  }

  private getPeriodBounds(now: Date): { periodStart: Date; periodEnd: Date } {
    const year = now.getUTCFullYear();
    const month = now.getUTCMonth();
    const periodStart = new Date(Date.UTC(year, month, 1, 0, 0, 0, 0));
    const periodEnd = new Date(Date.UTC(year, month + 1, 1, 0, 0, 0, 0));
    return { periodStart, periodEnd };
  }

  private async incrementUsageCounter(
    organizationId: string,
    counter: 'meetings' | 'aiActions',
  ): Promise<void> {
    const now = new Date();
    const { periodStart, periodEnd } = this.getPeriodBounds(now);

    await this.initializeUsageCounter(organizationId, periodStart, periodEnd, now);

    const meetingResetValue = counter === 'meetings' ? 1 : 0;
    const aiResetValue = counter === 'aiActions' ? 1 : 0;
    const meetingsIncrement = counter === 'meetings' ? 1 : 0;
    const aiIncrement = counter === 'aiActions' ? 1 : 0;

    await this.drizzle.db
      .update(organizationUsageCounters)
      .set({
        meetingsUsed: sqlOrNumber`
          CASE
            WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${meetingResetValue}
            ELSE ${organizationUsageCounters.meetingsUsed} + ${meetingsIncrement}
          END
        `,
        aiActionsUsed: sqlOrNumber`
          CASE
            WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${aiResetValue}
            ELSE ${organizationUsageCounters.aiActionsUsed} + ${aiIncrement}
          END
        `,
        periodStart: sqlOrDate`
          CASE
            WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${periodStart}
            ELSE ${organizationUsageCounters.periodStart}
          END
        `,
        periodEnd: sqlOrDate`
          CASE
            WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${periodEnd}
            ELSE ${organizationUsageCounters.periodEnd}
          END
        `,
        updatedAt: now,
      })
      .where(eq(organizationUsageCounters.organizationId, organizationId));

    // Keep free-quota gating exact at the boundary instead of TTL-stale.
    this.entitlementCache.invalidate(organizationId);
  }

  private async initializeUsageCounter(
    organizationId: string,
    periodStart: Date,
    periodEnd: Date,
    now: Date,
  ): Promise<void> {
    await this.drizzle.db
      .insert(organizationUsageCounters)
      .values({
        organizationId,
        meetingsUsed: 0,
        aiActionsUsed: 0,
        captureSessionsUsed: 0,
        captureMinutesUsed: 0,
        periodStart,
        periodEnd,
        updatedAt: now,
      })
      .onConflictDoNothing({ target: organizationUsageCounters.organizationId });
  }

  private async ensureUsageCounter(organizationId: string): Promise<void> {
    const now = new Date();
    const { periodStart, periodEnd } = this.getPeriodBounds(now);
    await this.initializeUsageCounter(organizationId, periodStart, periodEnd, now);

    await this.drizzle.db
      .update(organizationUsageCounters)
      .set({
        meetingsUsed: 0,
        aiActionsUsed: 0,
        captureSessionsUsed: 0,
        captureMinutesUsed: 0,
        periodStart,
        periodEnd,
        updatedAt: now,
      })
      .where(
        sqlOrBoolean`${organizationUsageCounters.organizationId} = ${organizationId} AND ${organizationUsageCounters.periodEnd} <= ${now}`,
      );
  }

  private async getUsageCounter(organizationId: string): Promise<{
    meetingsUsed: number;
    aiActionsUsed: number;
    captureSessionsUsed: number;
    captureMinutesUsed: number;
    periodStart: Date;
    periodEnd: Date;
  }> {
    await this.ensureUsageCounter(organizationId);

    const [usage] = await this.drizzle.db
      .select({
        meetingsUsed: organizationUsageCounters.meetingsUsed,
        aiActionsUsed: organizationUsageCounters.aiActionsUsed,
        captureSessionsUsed: organizationUsageCounters.captureSessionsUsed,
        captureMinutesUsed: organizationUsageCounters.captureMinutesUsed,
        periodStart: organizationUsageCounters.periodStart,
        periodEnd: organizationUsageCounters.periodEnd,
      })
      .from(organizationUsageCounters)
      .where(eq(organizationUsageCounters.organizationId, organizationId))
      .limit(1);

    const now = new Date();
    return {
      meetingsUsed: usage?.meetingsUsed ?? 0,
      aiActionsUsed: usage?.aiActionsUsed ?? 0,
      captureSessionsUsed: usage?.captureSessionsUsed ?? 0,
      captureMinutesUsed: usage?.captureMinutesUsed ?? 0,
      periodStart: usage?.periodStart ?? now,
      periodEnd: usage?.periodEnd ?? now,
    };
  }
}

const sqlOrNumber = sql<number>;
const sqlOrDate = sql<Date>;
const sqlOrBoolean = sql<boolean>;
