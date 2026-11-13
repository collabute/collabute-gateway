import type Stripe from 'stripe';
import {
  OBVEE_CREDIT_PACK_CENTS,
  OBVEE_CREDIT_PACK_SECONDS,
  PLAN_LIMITS,
  getMinimumSeatQuantity,
  normalizeBillingTier,
  normalizePersonalTier,
  type BillingTier,
  type PersonalTier,
} from '@/commerce/billing/billing.types';
import { activeCompTier, effectivePersonalTier } from '@/commerce/billing/personal-entitlement';

const MONTHLY_CENTS: Record<Exclude<BillingTier, 'free'>, { monthly: number; annual: number }> = {
  small_teams: { monthly: 2_400, annual: Math.round(19_900 / 12) },
  big_teams: { monthly: 3_600, annual: Math.round(29_900 / 12) },
};

export interface BillingSnapshot {
  organizationId: string;
  organizationName: string;
  tier: string;
  interval: string | null;
  seats: number | null;
  status: string | null;
}

export type MoneyStatus = 'paying' | 'trial' | 'comped';

export interface MoneyWorkspace {
  id: string;
  name: string;
  tier: 'Pro' | 'Business';
  interval: 'monthly' | 'annual';
  seats: number;
  monthlyCents: number;
  status: MoneyStatus;
}

export interface MoneySummary {
  source: 'stripe' | 'database';
  payingWorkspaces: number;
  trialingWorkspaces: number;
  seats: number;
  monthlyCents: number;
  tiers: Array<{
    tier: 'Pro' | 'Business';
    workspaces: number;
    seats: number;
    monthlyCents: number;
  }>;
  workspaces: MoneyWorkspace[];
}

const TIER_LABEL = {
  small_teams: 'Pro',
  big_teams: 'Business',
} as const;

const STATUS_ORDER: Record<MoneyStatus, number> = { paying: 0, trial: 1, comped: 2 };

/**
 * Database fallback for when Stripe can't be reached. Only `active` rows count
 * as paying: `trialing` grants access but hasn't been charged yet.
 */
export function summarizeMoney(rows: BillingSnapshot[]): MoneySummary {
  const workspaces: MoneyWorkspace[] = [];

  for (const row of rows) {
    if (row.status !== 'active' && row.status !== 'trialing') continue;
    const tier = normalizeBillingTier(row.tier);
    if (!tier || tier === 'free') continue;

    const interval = row.interval === 'annual' ? 'annual' : 'monthly';
    const seats = Math.max(row.seats ?? 0, getMinimumSeatQuantity(tier));
    workspaces.push({
      id: row.organizationId,
      name: row.organizationName,
      tier: TIER_LABEL[tier],
      interval,
      seats,
      monthlyCents: MONTHLY_CENTS[tier][interval] * seats,
      status: row.status === 'active' ? 'paying' : 'trial',
    });
  }

  return summarizeWorkspaces(workspaces, 'database');
}

/** Builds the money summary from the subscriptions Stripe actually holds. */
export function summarizeStripeMoney(workspaces: MoneyWorkspace[]): MoneySummary {
  return summarizeWorkspaces(workspaces, 'stripe');
}

function summarizeWorkspaces(
  workspaces: MoneyWorkspace[],
  source: MoneySummary['source'],
): MoneySummary {
  const sorted = [...workspaces].sort(
    (left, right) =>
      STATUS_ORDER[left.status] - STATUS_ORDER[right.status] ||
      right.monthlyCents - left.monthlyCents,
  );
  const paying = sorted.filter((workspace) => workspace.status === 'paying');

  const tiers = (['Pro', 'Business'] as const).map((label) => {
    const matching = paying.filter((workspace) => workspace.tier === label);
    return {
      tier: label,
      workspaces: matching.length,
      seats: matching.reduce((sum, workspace) => sum + workspace.seats, 0),
      monthlyCents: matching.reduce((sum, workspace) => sum + workspace.monthlyCents, 0),
    };
  });

  return {
    source,
    payingWorkspaces: paying.length,
    trialingWorkspaces: sorted.filter((workspace) => workspace.status === 'trial').length,
    seats: paying.reduce((sum, workspace) => sum + workspace.seats, 0),
    monthlyCents: paying.reduce((sum, workspace) => sum + workspace.monthlyCents, 0),
    tiers,
    workspaces: sorted,
  };
}

/**
 * Reads plan, seats and monthly value from a Stripe subscription. Annual prices
 * are spread over 12 months, and current discounts are applied, so a 100% coupon
 * reads as comped rather than paying.
 */
export function moneyFromStripeSubscription(
  subscription: Stripe.Subscription,
  options: { id: string; name: string; businessPriceIds: Set<string>; now: Date },
): MoneyWorkspace | null {
  if (subscription.status !== 'active' && subscription.status !== 'trialing') return null;

  let tier: MoneyWorkspace['tier'] = 'Pro';
  let interval: MoneyWorkspace['interval'] = 'monthly';
  let seats = 0;
  let grossCents = 0;

  for (const item of subscription.items.data) {
    const price = item.price;
    const quantity = item.quantity ?? 1;
    const months =
      price.recurring?.interval === 'year'
        ? 12 * (price.recurring.interval_count ?? 1)
        : price.recurring?.interval === 'month'
          ? price.recurring.interval_count ?? 1
          : 1;

    if (options.businessPriceIds.has(price.id) || price.lookup_key?.includes('business')) {
      tier = 'Business';
    }
    if (price.recurring?.interval === 'year') interval = 'annual';
    seats += quantity;
    grossCents += ((price.unit_amount ?? 0) * quantity) / months;
  }

  const monthlyCents = Math.max(
    0,
    Math.round(applyDiscounts(grossCents, activeDiscounts(subscription, options.now), interval)),
  );

  return {
    id: options.id,
    name: options.name,
    tier,
    interval,
    seats,
    monthlyCents,
    status: subscription.status === 'trialing' ? 'trial' : monthlyCents > 0 ? 'paying' : 'comped',
  };
}

function activeDiscounts(subscription: Stripe.Subscription, now: Date): Stripe.Discount[] {
  const own = subscription.discounts.filter(
    (discount): discount is Stripe.Discount => typeof discount !== 'string',
  );
  const customer = subscription.customer;
  const inherited =
    own.length === 0 && typeof customer !== 'string' && !customer.deleted && customer.discount
      ? [customer.discount]
      : [];

  return [...own, ...inherited].filter(
    (discount) => discount.end === null || discount.end * 1000 > now.getTime(),
  );
}

function applyDiscounts(
  monthlyCents: number,
  discounts: Stripe.Discount[],
  interval: MoneyWorkspace['interval'],
): number {
  let total = monthlyCents;
  for (const discount of discounts) {
    const coupon = discount.coupon;
    if (coupon.percent_off) {
      total *= 1 - coupon.percent_off / 100;
    } else if (coupon.amount_off) {
      total -= interval === 'annual' ? coupon.amount_off / 12 : coupon.amount_off;
    }
  }
  return total;
}

export interface SignupWeek {
  week: string;
  count: number;
}

export function fillWeeklySignups(
  rows: SignupWeek[],
  now: Date,
): Array<{ week: string; signups: number }> {
  const counts = new Map(rows.map((row) => [row.week, row.count]));
  const current = startOfUtcWeek(now);
  const weeks: Array<{ week: string; signups: number }> = [];

  for (let index = 7; index >= 0; index -= 1) {
    const week = new Date(current);
    week.setUTCDate(current.getUTCDate() - index * 7);
    const key = week.toISOString().slice(0, 10);
    weeks.push({ week: key, signups: counts.get(key) ?? 0 });
  }

  return weeks;
}

function startOfUtcWeek(date: Date): Date {
  const start = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = start.getUTCDay();
  const mondayOffset = day === 0 ? 6 : day - 1;
  start.setUTCDate(start.getUTCDate() - mondayOffset);
  return start;
}

export interface PersonalPlanRow {
  currentTier: string;
  status: string | null;
  stripeSubscriptionId: string | null;
  currentPeriodEnd: Date | null;
  cancelAtPeriodEnd: boolean;
  trialUsedAt: Date | null;
  trialEndsAt: Date | null;
  compTier: string | null;
  compUntil: Date | null;
  lifetimeTier?: string | null;
}

export interface PersonalPlanSummary {
  usersByTier: Record<PersonalTier, number>;
  payingUsers: number;
  trialingUsers: number;
  compedUsers: number;
  /** Flat plan prices of active subscriptions. */
  subscriptionMonthlyCents: number;
  /** Obvee credit packs bought in the last 30 days. */
  creditRevenueCents30d: number;
  monthlyCents: number;
}

/**
 * Personal plans (BILLING_V2): users by the tier they can use now, and
 * monthly revenue from flat plan prices plus Obvee credit packs.
 */
export function summarizePersonalPlans(input: {
  totalUsers: number;
  rows: PersonalPlanRow[];
  creditSecondsSold30d: number;
  now: Date;
}): PersonalPlanSummary {
  const usersByTier: Record<PersonalTier, number> = { free: 0, lite: 0, pro: 0, ultra: 0 };
  let payingUsers = 0;
  let trialingUsers = 0;
  let compedUsers = 0;
  let subscriptionMonthlyCents = 0;

  for (const row of input.rows) {
    const tier = effectivePersonalTier(row, input.now);
    if (tier !== 'free') usersByTier[tier] += 1;

    const paidTier = normalizePersonalTier(row.currentTier);
    if (row.status === 'active' && paidTier && paidTier !== 'free') {
      payingUsers += 1;
      subscriptionMonthlyCents += PLAN_LIMITS[paidTier].priceCents;
    } else if (row.status === 'trialing') {
      trialingUsers += 1;
    }
    if (activeCompTier(row, input.now)) compedUsers += 1;
  }

  const paidOrComped = usersByTier.lite + usersByTier.pro + usersByTier.ultra;
  usersByTier.free = Math.max(0, input.totalUsers - paidOrComped);
  const creditRevenueCents30d = Math.round(
    (Math.max(0, input.creditSecondsSold30d) / OBVEE_CREDIT_PACK_SECONDS) * OBVEE_CREDIT_PACK_CENTS,
  );

  return {
    usersByTier,
    payingUsers,
    trialingUsers,
    compedUsers,
    subscriptionMonthlyCents,
    creditRevenueCents30d,
    monthlyCents: subscriptionMonthlyCents + creditRevenueCents30d,
  };
}
