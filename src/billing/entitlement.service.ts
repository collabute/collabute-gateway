import { Injectable, Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { member } from '@/database/schema/auth';
import { organizationUsageCounters } from '@/database/schema/billing';
import { BillingService } from './billing.service';

const FREE_QUOTA = {
  meetingsLimit: 10,
  aiActionsLimit: 100,
} as const;

export interface BillingEntitlement {
  subscribed: boolean;
  memberCount: number;
  usagePeriod: {
    periodStart: string;
    periodEnd: string;
  };
  freeQuota: {
    meetingsLimit: number;
    aiActionsLimit: number;
  };
  usage: {
    meetingsUsed: number;
    aiActionsUsed: number;
  };
  gates: {
    canRecord: boolean;
    canUseAI: boolean;
    canUsePremiumIntegrations: boolean;
    reason?:
      | 'TEAM_SIZE_REQUIRES_SUBSCRIPTION'
      | 'FREE_QUOTA_EXCEEDED'
      | 'PREMIUM_FEATURE_REQUIRES_SUBSCRIPTION';
  };
  requiresSubscription: boolean;
}

@Injectable()
export class EntitlementService {
  private readonly logger = new Logger(EntitlementService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly billingService: BillingService,
  ) {}

  async getEntitlement(organizationId: string): Promise<BillingEntitlement> {
    const [billingResult, memberCountResult, usageResult] = await Promise.allSettled([
      this.billingService.getStatus(organizationId),
      this.getMemberCount(organizationId),
      this.getUsageCounter(organizationId),
    ]);

    const billing =
      billingResult.status === 'fulfilled' ? billingResult.value : { subscribed: false };
    const memberCount = memberCountResult.status === 'fulfilled' ? memberCountResult.value : 0;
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
          };

    if (billingResult.status === 'rejected') {
      this.logger.warn(
        `Billing status unavailable for org ${organizationId}; using unsubscribed fallback: ${String(
          billingResult.reason,
        )}`,
      );
    }
    if (memberCountResult.status === 'rejected') {
      this.logger.warn(
        `Member count unavailable for org ${organizationId}; using 0 fallback: ${String(
          memberCountResult.reason,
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

    const subscribed = billing.subscribed;
    const meetsTeamTrigger = memberCount >= 2;
    const meetsUsageTrigger =
      usage.meetingsUsed >= FREE_QUOTA.meetingsLimit ||
      usage.aiActionsUsed >= FREE_QUOTA.aiActionsLimit;

    const requiresSubscription = !subscribed && (meetsTeamTrigger || meetsUsageTrigger);
    const usageRestricted = !subscribed && meetsUsageTrigger;

    const reason = requiresSubscription
      ? meetsTeamTrigger
        ? 'TEAM_SIZE_REQUIRES_SUBSCRIPTION'
        : 'FREE_QUOTA_EXCEEDED'
      : undefined;

    return {
      subscribed,
      memberCount,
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
      },
      gates: {
        canRecord: !usageRestricted,
        canUseAI: !usageRestricted,
        canUsePremiumIntegrations: subscribed,
        reason: usageRestricted ? 'FREE_QUOTA_EXCEEDED' : undefined,
      },
      requiresSubscription,
    };
  }

  async incrementMeetingsUsed(organizationId: string): Promise<void> {
    await this.incrementUsageCounter(organizationId, 'meetings');
  }

  async incrementAiActionsUsed(organizationId: string): Promise<void> {
    await this.incrementUsageCounter(organizationId, 'aiActions');
  }

  private async getMemberCount(organizationId: string): Promise<number> {
    const [row] = await this.drizzle.db
      .select({ count: sql<number>`count(*)::int` })
      .from(member)
      .where(eq(member.organizationId, organizationId));

    return row?.count ?? 0;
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
        meetingsUsed: sql<number>`
          CASE
            WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${meetingResetValue}
            ELSE ${organizationUsageCounters.meetingsUsed} + ${meetingsIncrement}
          END
        `,
        aiActionsUsed: sql<number>`
          CASE
            WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${aiResetValue}
            ELSE ${organizationUsageCounters.aiActionsUsed} + ${aiIncrement}
          END
        `,
        periodStart: sql<Date>`
          CASE
            WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${periodStart}
            ELSE ${organizationUsageCounters.periodStart}
          END
        `,
        periodEnd: sql<Date>`
          CASE
            WHEN ${organizationUsageCounters.periodEnd} <= ${now} THEN ${periodEnd}
            ELSE ${organizationUsageCounters.periodEnd}
          END
        `,
        updatedAt: now,
      })
      .where(eq(organizationUsageCounters.organizationId, organizationId));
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
        periodStart,
        periodEnd,
        updatedAt: now,
      })
      .where(
        sql`${organizationUsageCounters.organizationId} = ${organizationId} AND ${organizationUsageCounters.periodEnd} <= ${now}`,
      );
  }

  private async getUsageCounter(organizationId: string): Promise<{
    meetingsUsed: number;
    aiActionsUsed: number;
    periodStart: Date;
    periodEnd: Date;
  }> {
    await this.ensureUsageCounter(organizationId);

    const [usage] = await this.drizzle.db
      .select({
        meetingsUsed: organizationUsageCounters.meetingsUsed,
        aiActionsUsed: organizationUsageCounters.aiActionsUsed,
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
      periodStart: usage?.periodStart ?? now,
      periodEnd: usage?.periodEnd ?? now,
    };
  }
}
