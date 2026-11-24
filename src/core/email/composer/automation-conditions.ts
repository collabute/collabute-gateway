import { Injectable } from '@nestjs/common';
import { and, eq, gt, inArray, isNotNull, sql } from 'drizzle-orm';
import Stripe from 'stripe';
import { ConfigService } from '@/core/config/config.service';
import type { Config } from '@/core/config/config.types';
import { DrizzleService } from '@/database/drizzle.service';
import {
  googleOAuthTokens,
  invitations,
  linearIdentities,
  meetingParticipants,
  meetings,
  notionConnections,
  slackIdentities,
  transcriptions,
  userBilling,
  type EmailAutomationCondition,
} from '@/database/schema';
import type { AutomationConditionKey } from './automation-catalog';

export interface ConditionSubject {
  userId: string | null;
  data: Record<string, string>;
}

/** True when every "only if" holds. Pure over a resolved fact lookup, for tests. */
export async function allHold(
  conditions: EmailAutomationCondition[],
  fact: (key: AutomationConditionKey) => Promise<boolean>,
): Promise<boolean> {
  for (const condition of conditions) {
    const value = await fact(condition.key as AutomationConditionKey);
    if (value === condition.negate) return false;
  }
  return true;
}

/** The first "stop if" that holds, or null. */
export async function firstThatHolds(
  conditions: EmailAutomationCondition[],
  fact: (key: AutomationConditionKey) => Promise<boolean>,
): Promise<EmailAutomationCondition | null> {
  for (const condition of conditions) {
    const value = await fact(condition.key as AutomationConditionKey);
    if (value !== condition.negate) return condition;
  }
  return null;
}

const exists = async (query: Promise<unknown[]>) => (await query).length > 0;

export interface Renewal {
  /** The next charge after discounts, e.g. "$29.00". */
  amount: string;
}

/** False when the subscription is set to end rather than renew. Pure, for tests. */
export function subscriptionRenews(
  subscription: Pick<Stripe.Subscription, 'status' | 'cancel_at_period_end' | 'cancel_at' | 'trial_end'>,
): boolean {
  if (subscription.status !== 'trialing' && subscription.status !== 'active') return false;
  if (subscription.cancel_at_period_end) return false;
  return !subscription.cancel_at || (subscription.trial_end !== null && subscription.cancel_at > subscription.trial_end);
}

/** The next charge from Stripe's invoice preview, or null when it is nothing (e.g. a 100% coupon). Pure, for tests. */
export function renewalFrom(preview: Pick<Stripe.Invoice, 'amount_due' | 'currency'>): Renewal | null {
  if (preview.amount_due <= 0) return null;
  const format = new Intl.NumberFormat('en-US', { style: 'currency', currency: preview.currency.toUpperCase() });
  const minorUnits = format.resolvedOptions().maximumFractionDigits ?? 2;
  return { amount: format.format(preview.amount_due / 10 ** minorUnits) };
}

/**
 * Answers automation conditions from the shared database at the moment an
 * email is due, so nothing depends on PostHog events arriving.
 */
@Injectable()
export class AutomationConditions {
  private readonly stripe: Stripe | null;
  private readonly renewals = new WeakMap<ConditionSubject, Promise<Renewal | null>>();

  constructor(
    private readonly drizzle: DrizzleService,
    configService: ConfigService,
  ) {
    const secretKey = configService.get('STRIPE_SECRET_KEY' as keyof Config) as string | undefined;
    this.stripe = secretKey ? new Stripe(secretKey, { apiVersion: '2025-08-27.basil' }) : null;
  }

  /**
   * What the person's subscription will charge next, read from Stripe when the
   * email is due. Null when it won't renew with a charge or Stripe isn't set up,
   * so an email never promises a charge it can't confirm. Memoised per subject.
   */
  renewal(subject: ConditionSubject): Promise<Renewal | null> {
    let value = this.renewals.get(subject);
    if (!value) {
      value = this.readRenewal(subject);
      this.renewals.set(subject, value);
    }
    return value;
  }

  private async readRenewal(subject: ConditionSubject): Promise<Renewal | null> {
    if (!this.stripe) return null;
    let subscriptionId = subject.data.subscription_id || null;
    if (!subscriptionId && subject.userId) {
      const [billing] = await this.drizzle.db
        .select({ subscriptionId: userBilling.stripeSubscriptionId })
        .from(userBilling)
        .where(eq(userBilling.userId, subject.userId))
        .limit(1);
      subscriptionId = billing?.subscriptionId ?? null;
    }
    if (!subscriptionId) return null;
    const subscription = await this.stripe.subscriptions.retrieve(subscriptionId);
    if (!subscriptionRenews(subscription)) return null;
    return renewalFrom(await this.stripe.invoices.createPreview({ subscription: subscriptionId }));
  }

  /** A memoised fact lookup for one person, so several conditions share queries. */
  factsFor(subject: ConditionSubject): (key: AutomationConditionKey) => Promise<boolean> {
    const cache = new Map<AutomationConditionKey, Promise<boolean>>();
    return (key) => {
      let value = cache.get(key);
      if (!value) {
        value = this.evaluate(key, subject);
        cache.set(key, value);
      }
      return value;
    };
  }

  private async evaluate(key: AutomationConditionKey, subject: ConditionSubject): Promise<boolean> {
    const db = this.drizzle.db;
    if (key === 'invite_pending') {
      const invitationId = subject.data.invitation_id;
      if (!invitationId) return false;
      return exists(
        db
          .select({ id: invitations.id })
          .from(invitations)
          .where(and(eq(invitations.id, invitationId), eq(invitations.status, 'pending'), gt(invitations.expiresAt, new Date())))
          .limit(1),
      );
    }

    const userId = subject.userId;
    if (!userId) return false;

    switch (key) {
      case 'recorded_meeting':
        return (
          (await exists(
            db.select({ id: meetings.id }).from(meetings).where(and(eq(meetings.createdBy, userId), isNotNull(meetings.actualStart))).limit(1),
          )) ||
          exists(
            db
              .select({ id: meetingParticipants.id })
              .from(meetingParticipants)
              .innerJoin(meetings, eq(meetingParticipants.meetingId, meetings.id))
              .where(and(eq(meetingParticipants.matchedUserId, userId), isNotNull(meetings.actualStart)))
              .limit(1),
          )
        );
      case 'has_transcript':
        return exists(
          db
            .select({ id: transcriptions.id })
            .from(transcriptions)
            .innerJoin(meetings, eq(transcriptions.meetingId, meetings.id))
            .where(eq(meetings.createdBy, userId))
            .limit(1),
        );
      case 'connected_integration': {
        const checks = await Promise.all([
          exists(db.select({ id: linearIdentities.id }).from(linearIdentities).where(eq(linearIdentities.userId, userId)).limit(1)),
          exists(db.select({ id: slackIdentities.id }).from(slackIdentities).where(eq(slackIdentities.userId, userId)).limit(1)),
          exists(db.select({ id: googleOAuthTokens.id }).from(googleOAuthTokens).where(eq(googleOAuthTokens.userId, userId)).limit(1)),
          exists(db.select({ id: notionConnections.id }).from(notionConnections).where(eq(notionConnections.userId, userId)).limit(1)),
        ]);
        return checks.some(Boolean);
      }
      case 'is_paying':
        return exists(
          db
            .select({ id: userBilling.id })
            .from(userBilling)
            .where(and(eq(userBilling.userId, userId), eq(userBilling.status, 'active'), sql`${userBilling.currentTier} <> 'free'`))
            .limit(1),
        );
      case 'is_trialing':
        return this.billingStatusIn(userId, ['trialing']);
      case 'subscription_active':
        return this.billingStatusIn(userId, ['active', 'trialing']);
      case 'payment_past_due':
        return this.billingStatusIn(userId, ['past_due', 'unpaid']);
      case 'renews_with_charge':
        return (await this.renewal(subject)) !== null;
      default:
        return false;
    }
  }

  private billingStatusIn(userId: string, statuses: string[]): Promise<boolean> {
    return exists(
      this.drizzle.db
        .select({ id: userBilling.id })
        .from(userBilling)
        .where(and(eq(userBilling.userId, userId), inArray(userBilling.status, statuses)))
        .limit(1),
    );
  }
}
