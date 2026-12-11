import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  obveeCreditLedger,
  obveeUsageEvents,
  userBilling,
  userUsageCounters,
  type UserBilling,
  type UserUsageCounters,
} from '@/database/schema/billing';
import type { ObveeUsageSource } from './billing.types';
import { splitObveeSeconds, type UsagePeriod } from './personal-entitlement';

export type UserBillingPatch = Partial<
  Omit<typeof userBilling.$inferInsert, 'id' | 'userId' | 'createdAt' | 'updatedAt'>
>;

export interface ObveeUsageResult {
  /** false when the event key was already recorded (a retry). */
  recorded: boolean;
  fromIncluded: number;
  fromCredits: number;
}

/**
 * SQL for personal plans. Kept apart from the entitlement rules so the rules
 * stay pure and the services can be tested against an in-memory store.
 */
@Injectable()
export class PersonalBillingStore {
  constructor(private readonly drizzle: DrizzleService) {}

  async getBilling(userId: string): Promise<UserBilling | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(userBilling)
      .where(eq(userBilling.userId, userId))
      .limit(1);
    return row ?? null;
  }

  async findBillingByStripeCustomer(customerId: string): Promise<UserBilling | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(userBilling)
      .where(eq(userBilling.stripeCustomerId, customerId))
      .limit(1);
    return row ?? null;
  }

  async findBillingByStripeSubscription(subscriptionId: string): Promise<UserBilling | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(userBilling)
      .where(eq(userBilling.stripeSubscriptionId, subscriptionId))
      .limit(1);
    return row ?? null;
  }

  async upsertBilling(userId: string, patch: UserBillingPatch): Promise<void> {
    await this.drizzle.db
      .insert(userBilling)
      .values({ userId, ...patch })
      .onConflictDoUpdate({
        target: userBilling.userId,
        set: { ...patch, updatedAt: new Date() },
      });
  }

  /**
   * Adds `days` of Pro comp in one statement, after any Pro (or legacy Ultra)
   * comp still running, so two grants at once both count. A running Enterprise
   * comp is left alone.
   */
  async extendProComp(userId: string, days: number): Promise<Date | null> {
    const higherRunning = sql`(${userBilling.compTier} = 'enterprise' and ${userBilling.compUntil} > now())`;
    const [row] = await this.drizzle.db
      .insert(userBilling)
      .values({
        userId,
        compTier: 'pro',
        compUntil: sql`now() + make_interval(days => ${days}::int)`,
      })
      .onConflictDoUpdate({
        target: userBilling.userId,
        set: {
          compTier: sql`case when ${higherRunning} then ${userBilling.compTier} else 'pro' end`,
          compUntil: sql`case when ${higherRunning} then ${userBilling.compUntil} else greatest(case when ${userBilling.compTier} in ('pro', 'ultra') then ${userBilling.compUntil} end, now()) + make_interval(days => ${days}::int) end`,
          updatedAt: new Date(),
        },
      })
      .returning({ compUntil: userBilling.compUntil });
    return row?.compUntil ?? null;
  }

  async getUsage(userId: string): Promise<UserUsageCounters | null> {
    const [row] = await this.drizzle.db
      .select()
      .from(userUsageCounters)
      .where(eq(userUsageCounters.userId, userId))
      .limit(1);
    return row ?? null;
  }

  async getCreditSeconds(userId: string): Promise<number> {
    const [row] = await this.drizzle.db
      .select({ balance: sql<number>`coalesce(sum(${obveeCreditLedger.deltaSeconds}), 0)::int` })
      .from(obveeCreditLedger)
      .where(eq(obveeCreditLedger.userId, userId));
    return Number(row?.balance ?? 0);
  }

  /** Adds one meeting or AI action, starting a fresh period when the stored one is over. */
  async incrementCounter(
    userId: string,
    counter: 'meetings' | 'aiActions',
    period: UsagePeriod,
  ): Promise<void> {
    await this.ensureCounter(this.drizzle.db, userId, period);
    const samePeriod = sql`${userUsageCounters.periodEnd} = ${period.end}`;
    const meetingsDelta = counter === 'meetings' ? 1 : 0;
    const aiDelta = counter === 'aiActions' ? 1 : 0;

    await this.drizzle.db
      .update(userUsageCounters)
      .set({
        meetingsUsed: sql<number>`CASE WHEN ${samePeriod} THEN ${userUsageCounters.meetingsUsed} + ${meetingsDelta} ELSE ${meetingsDelta} END`,
        aiActionsUsed: sql<number>`CASE WHEN ${samePeriod} THEN ${userUsageCounters.aiActionsUsed} + ${aiDelta} ELSE ${aiDelta} END`,
        obveeSecondsUsed: sql<number>`CASE WHEN ${samePeriod} THEN ${userUsageCounters.obveeSecondsUsed} ELSE 0 END`,
        captureMinutesUsed: sql<number>`CASE WHEN ${samePeriod} THEN ${userUsageCounters.captureMinutesUsed} ELSE 0 END`,
        periodStart: period.start,
        periodEnd: period.end,
        updatedAt: new Date(),
      })
      .where(eq(userUsageCounters.userId, userId));
  }

  /**
   * Records one Obvee event exactly once per (user, event key). Included
   * seconds are used first, then credits are debited, all in one transaction
   * holding the user's counter row lock so concurrent events can't double-spend.
   */
  async recordObveeUsage(input: {
    userId: string;
    eventKey: string;
    seconds: number;
    source: ObveeUsageSource;
    period: UsagePeriod;
    includedSeconds: number;
  }): Promise<ObveeUsageResult> {
    const seconds = Math.max(0, Math.ceil(input.seconds));
    return this.drizzle.db.transaction(async (tx) => {
      const [claim] = await tx
        .insert(obveeUsageEvents)
        .values({
          userId: input.userId,
          eventKey: input.eventKey,
          seconds,
          source: input.source,
        })
        .onConflictDoNothing({ target: [obveeUsageEvents.userId, obveeUsageEvents.eventKey] })
        .returning({ id: obveeUsageEvents.id });
      if (!claim) return { recorded: false, fromIncluded: 0, fromCredits: 0 };

      await this.ensureCounter(tx, input.userId, input.period);
      const [counter] = await tx
        .select()
        .from(userUsageCounters)
        .where(eq(userUsageCounters.userId, input.userId))
        .for('update');
      const samePeriod = counter?.periodEnd.getTime() === input.period.end.getTime();
      const usedBefore = samePeriod ? (counter?.obveeSecondsUsed ?? 0) : 0;

      const [balanceRow] = await tx
        .select({ balance: sql<number>`coalesce(sum(${obveeCreditLedger.deltaSeconds}), 0)::int` })
        .from(obveeCreditLedger)
        .where(eq(obveeCreditLedger.userId, input.userId));
      const split = splitObveeSeconds({
        seconds,
        includedSeconds: input.includedSeconds,
        usedSecondsBefore: usedBefore,
        creditSeconds: Number(balanceRow?.balance ?? 0),
      });

      await tx
        .update(userUsageCounters)
        .set(
          samePeriod
            ? { obveeSecondsUsed: usedBefore + seconds, updatedAt: new Date() }
            : {
                meetingsUsed: 0,
                aiActionsUsed: 0,
                captureMinutesUsed: 0,
                obveeSecondsUsed: seconds,
                periodStart: input.period.start,
                periodEnd: input.period.end,
                updatedAt: new Date(),
              },
        )
        .where(eq(userUsageCounters.userId, input.userId));

      if (split.fromCredits > 0) {
        await tx.insert(obveeCreditLedger).values({
          userId: input.userId,
          deltaSeconds: -split.fromCredits,
          reason: 'usage',
        });
      }

      return { recorded: true, fromIncluded: split.fromIncluded, fromCredits: split.fromCredits };
    });
  }

  /** Adds purchased credits once per Checkout Session. false when already granted. */
  async grantCredits(input: {
    userId: string;
    seconds: number;
    stripeCheckoutSessionId: string;
  }): Promise<boolean> {
    const [row] = await this.drizzle.db
      .insert(obveeCreditLedger)
      .values({
        userId: input.userId,
        deltaSeconds: input.seconds,
        reason: 'purchase',
        stripeCheckoutSessionId: input.stripeCheckoutSessionId,
      })
      .onConflictDoNothing({ target: obveeCreditLedger.stripeCheckoutSessionId })
      .returning({ id: obveeCreditLedger.id });
    return Boolean(row);
  }

  private async ensureCounter(
    db: Pick<DrizzleService['db'], 'insert'>,
    userId: string,
    period: UsagePeriod,
  ): Promise<void> {
    await db
      .insert(userUsageCounters)
      .values({ userId, periodStart: period.start, periodEnd: period.end })
      .onConflictDoNothing({ target: userUsageCounters.userId });
  }
}
