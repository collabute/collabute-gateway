import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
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
  constructor(
    private readonly drizzle: DrizzleService,
    private readonly billingService: BillingService,
  ) {}

  async getEntitlement(organizationId: string): Promise<BillingEntitlement> {
    const [billing, memberCount, usage] = await Promise.all([
      this.billingService.getStatus(organizationId),
      this.getMemberCount(organizationId),
      this.getUsageCounter(organizationId),
    ]);

    const subscribed = billing.subscribed;
    const meetsTeamTrigger = memberCount >= 2;
    const meetsUsageTrigger =
      usage.meetingsUsed >= FREE_QUOTA.meetingsLimit ||
      usage.aiActionsUsed >= FREE_QUOTA.aiActionsLimit;

    const requiresSubscription = !subscribed && (meetsTeamTrigger || meetsUsageTrigger);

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
        canRecord: !requiresSubscription,
        canUseAI: !requiresSubscription,
        canUsePremiumIntegrations: subscribed,
        reason,
      },
      requiresSubscription,
    };
  }

  async incrementMeetingsUsed(organizationId: string): Promise<void> {
    await this.ensureUsageCounter(organizationId);
    await this.drizzle.db
      .update(organizationUsageCounters)
      .set({
        meetingsUsed: sql`${organizationUsageCounters.meetingsUsed} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(organizationUsageCounters.organizationId, organizationId));
  }

  async incrementAiActionsUsed(organizationId: string): Promise<void> {
    await this.ensureUsageCounter(organizationId);
    await this.drizzle.db
      .update(organizationUsageCounters)
      .set({
        aiActionsUsed: sql`${organizationUsageCounters.aiActionsUsed} + 1`,
        updatedAt: new Date(),
      })
      .where(eq(organizationUsageCounters.organizationId, organizationId));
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

  private async ensureUsageCounter(organizationId: string): Promise<void> {
    const now = new Date();
    const [existing] = await this.drizzle.db
      .select()
      .from(organizationUsageCounters)
      .where(eq(organizationUsageCounters.organizationId, organizationId))
      .limit(1);

    if (!existing) {
      const { periodStart, periodEnd } = this.getPeriodBounds(now);
      await this.drizzle.db.insert(organizationUsageCounters).values({
        organizationId,
        meetingsUsed: 0,
        aiActionsUsed: 0,
        periodStart,
        periodEnd,
      });
      return;
    }

    if (existing.periodEnd <= now) {
      const { periodStart, periodEnd } = this.getPeriodBounds(now);
      await this.drizzle.db
        .update(organizationUsageCounters)
        .set({
          meetingsUsed: 0,
          aiActionsUsed: 0,
          periodStart,
          periodEnd,
          updatedAt: now,
        })
        .where(eq(organizationUsageCounters.organizationId, organizationId));
    }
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
