import type { UserBilling, UserUsageCounters } from '@/database/schema/billing';
import type { ObveeUsageSource } from './billing.types';
import type { ObveeUsageResult, PersonalBillingStore, UserBillingPatch } from './personal-billing.store';
import { splitObveeSeconds, type UsagePeriod } from './personal-entitlement';

/**
 * In-memory PersonalBillingStore for specs. Mirrors the SQL's unique keys:
 * (user_id, event_key) on usage events and stripe_checkout_session_id on
 * credit purchases.
 */
export class FakePersonalBillingStore
  implements
    Pick<
      PersonalBillingStore,
      | 'getBilling'
      | 'findBillingByStripeCustomer'
      | 'findBillingByStripeSubscription'
      | 'upsertBilling'
      | 'getUsage'
      | 'getCreditSeconds'
      | 'incrementCounter'
      | 'recordObveeUsage'
      | 'grantCredits'
    >
{
  readonly billing = new Map<string, UserBilling>();
  readonly usage = new Map<string, UserUsageCounters>();
  readonly events = new Map<string, { seconds: number; source: ObveeUsageSource }>();
  readonly ledger: Array<{
    userId: string;
    deltaSeconds: number;
    reason: string;
    stripeCheckoutSessionId: string | null;
  }> = [];

  async getBilling(userId: string): Promise<UserBilling | null> {
    return this.billing.get(userId) ?? null;
  }

  async findBillingByStripeCustomer(customerId: string): Promise<UserBilling | null> {
    return [...this.billing.values()].find((row) => row.stripeCustomerId === customerId) ?? null;
  }

  async findBillingByStripeSubscription(subscriptionId: string): Promise<UserBilling | null> {
    return (
      [...this.billing.values()].find((row) => row.stripeSubscriptionId === subscriptionId) ?? null
    );
  }

  async upsertBilling(userId: string, patch: UserBillingPatch): Promise<void> {
    const now = new Date();
    const existing: UserBilling = this.billing.get(userId) ?? {
      id: `ub_${userId}`,
      userId,
      stripeCustomerId: null,
      stripeSubscriptionId: null,
      status: null,
      currentTier: 'free',
      currentPeriodEnd: null,
      cancelAtPeriodEnd: false,
      stripePriceId: null,
      pendingTier: null,
      pendingEffectiveAt: null,
      trialUsedAt: null,
      trialEndsAt: null,
      compTier: null,
      compUntil: null,
      lifetimeTier: null,
      liteMigratedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const defined = Object.fromEntries(
      Object.entries(patch).filter(([, value]) => value !== undefined),
    ) as Partial<UserBilling>;
    this.billing.set(userId, { ...existing, ...defined, updatedAt: now });
  }

  async getUsage(userId: string): Promise<UserUsageCounters | null> {
    return this.usage.get(userId) ?? null;
  }

  async getCreditSeconds(userId: string): Promise<number> {
    return this.ledger
      .filter((entry) => entry.userId === userId)
      .reduce((sum, entry) => sum + entry.deltaSeconds, 0);
  }

  async incrementCounter(
    userId: string,
    counter: 'meetings' | 'aiActions',
    period: UsagePeriod,
  ): Promise<void> {
    const row = this.counterFor(userId, period);
    if (counter === 'meetings') row.meetingsUsed += 1;
    else row.aiActionsUsed += 1;
  }

  async recordObveeUsage(input: {
    userId: string;
    eventKey: string;
    seconds: number;
    source: ObveeUsageSource;
    period: UsagePeriod;
    includedSeconds: number;
  }): Promise<ObveeUsageResult> {
    const key = `${input.userId}\u0000${input.eventKey}`;
    if (this.events.has(key)) return { recorded: false, fromIncluded: 0, fromCredits: 0 };
    const seconds = Math.max(0, Math.ceil(input.seconds));
    this.events.set(key, { seconds, source: input.source });

    const row = this.counterFor(input.userId, input.period);
    const split = splitObveeSeconds({
      seconds,
      includedSeconds: input.includedSeconds,
      usedSecondsBefore: row.obveeSecondsUsed,
      creditSeconds: await this.getCreditSeconds(input.userId),
    });
    row.obveeSecondsUsed += seconds;
    if (split.fromCredits > 0) {
      this.ledger.push({
        userId: input.userId,
        deltaSeconds: -split.fromCredits,
        reason: 'usage',
        stripeCheckoutSessionId: null,
      });
    }
    return { recorded: true, fromIncluded: split.fromIncluded, fromCredits: split.fromCredits };
  }

  async grantCredits(input: {
    userId: string;
    seconds: number;
    stripeCheckoutSessionId: string;
  }): Promise<boolean> {
    if (this.ledger.some((entry) => entry.stripeCheckoutSessionId === input.stripeCheckoutSessionId)) {
      return false;
    }
    this.ledger.push({
      userId: input.userId,
      deltaSeconds: input.seconds,
      reason: 'purchase',
      stripeCheckoutSessionId: input.stripeCheckoutSessionId,
    });
    return true;
  }

  private counterFor(userId: string, period: UsagePeriod): UserUsageCounters {
    const now = new Date();
    const existing = this.usage.get(userId);
    if (existing && existing.periodEnd.getTime() === period.end.getTime()) return existing;
    const fresh: UserUsageCounters = {
      id: `uc_${userId}`,
      userId,
      meetingsUsed: 0,
      aiActionsUsed: 0,
      obveeSecondsUsed: 0,
      captureMinutesUsed: 0,
      periodStart: period.start,
      periodEnd: period.end,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.usage.set(userId, fresh);
    return fresh;
  }
}
