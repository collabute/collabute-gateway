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

/** The coupon on a subscription; `endsAt` is null while it runs forever or until the next invoice. */
export interface MoneyCoupon {
  name: string;
  percentOff: number | null;
  amountOffCents: number | null;
  duration: Stripe.Coupon.Duration;
  endsAt: string | null;
}

export interface MoneyWorkspace {
  id: string;
  name: string;
  tier: 'Pro' | 'Business';
  /** The plan the Stripe price sells, such as Lite, Pro, Ultra or Team Pro. */
  plan: string;
  interval: 'monthly' | 'annual';
  seats: number;
  /** What the customer is charged per month now; 0 unless paying. */
  monthlyCents: number;
  /** Price per month before any coupon or credit. */
  listMonthlyCents: number;
  /** `comped`: a coupon or account credit covers the current period, so nothing was charged. */
  status: MoneyStatus;
  coupon: MoneyCoupon | null;
}

export interface MoneySummary {
  source: 'stripe' | 'database';
  payingWorkspaces: number;
  trialingWorkspaces: number;
  compedWorkspaces: number;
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

const TEAM_PLAN_LABEL = {
  small_teams: 'Team Pro',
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
      plan: TEAM_PLAN_LABEL[tier],
      interval,
      seats,
      monthlyCents: MONTHLY_CENTS[tier][interval] * seats,
      listMonthlyCents: MONTHLY_CENTS[tier][interval] * seats,
      status: row.status === 'active' ? 'paying' : 'trial',
      coupon: null,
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
    compedWorkspaces: sorted.filter((workspace) => workspace.status === 'comped').length,
    seats: paying.reduce((sum, workspace) => sum + workspace.seats, 0),
    monthlyCents: paying.reduce((sum, workspace) => sum + workspace.monthlyCents, 0),
    tiers,
    workspaces: sorted,
  };
}

/**
 * Reads plan, seats and monthly value from a Stripe subscription.
 *
 * An active subscription is `paying` only when money is charged for the
 * current period. When the current period's invoice came to $0 because a
 * coupon or account credit covered it, or an attached coupon still takes the
 * price to $0, it is `comped`. A one-time coupon is gone from the
 * subscription once used, so the current period's invoice is what shows it.
 * `monthlyCents` is what paying subscriptions are charged after discounts,
 * with annual prices spread over 12 months.
 */
export function moneyFromStripeSubscription(
  subscription: Stripe.Subscription,
  options: { id: string; name: string; planNames: Map<string, string>; now: Date },
): MoneyWorkspace | null {
  if (subscription.status !== 'active' && subscription.status !== 'trialing') return null;

  let tier: MoneyWorkspace['tier'] = 'Pro';
  let plan: string | undefined;
  let interval: MoneyWorkspace['interval'] = 'monthly';
  let seats = 0;
  let grossCents = 0;
  let periodStart = Number.POSITIVE_INFINITY;
  let periodEnd = 0;

  for (const item of subscription.items.data) {
    const price = item.price;
    const quantity = item.quantity ?? 1;
    const months =
      price.recurring?.interval === 'year'
        ? 12 * (price.recurring.interval_count ?? 1)
        : price.recurring?.interval === 'month'
          ? price.recurring.interval_count ?? 1
          : 1;

    plan ??= options.planNames.get(price.id);
    if (options.planNames.get(price.id) === 'Business' || price.lookup_key?.includes('business')) {
      tier = 'Business';
    }
    if (price.recurring?.interval === 'year') interval = 'annual';
    seats += quantity;
    grossCents += ((price.unit_amount ?? 0) * quantity) / months;
    if (item.current_period_start) periodStart = Math.min(periodStart, item.current_period_start);
    if (item.current_period_end) periodEnd = Math.max(periodEnd, item.current_period_end);
  }

  const attached = activeDiscounts(subscription, options.now);
  const invoice =
    subscription.status === 'active' ? currentPeriodInvoice(subscription, periodStart) : null;
  const chargedCents = invoice
    ? invoice.amount_due === 0
      ? 0
      : (invoice.subtotal - discountTotal(invoice) - creditApplied(invoice)) /
        (interval === 'annual' ? 12 : 1)
    : applyDiscounts(grossCents, attached, interval);
  const monthlyCents = Math.max(0, Math.round(chargedCents));
  const status: MoneyStatus =
    subscription.status === 'trialing' ? 'trial' : monthlyCents > 0 ? 'paying' : 'comped';

  const invoiceDiscount = invoice?.discounts.find(
    (discount): discount is Stripe.Discount | Stripe.DeletedDiscount => typeof discount !== 'string',
  );
  const coupon = attached[0]
    ? couponSummary(attached[0].coupon, attached[0].end)
    : invoiceDiscount
      ? couponSummary(invoiceDiscount.coupon, periodEnd || null)
      : null;

  return {
    id: options.id,
    name: options.name,
    tier,
    plan: plan ?? tier,
    interval,
    seats,
    monthlyCents: status === 'paying' ? monthlyCents : 0,
    listMonthlyCents: Math.round(grossCents),
    status,
    coupon,
  };
}

/** The latest invoice when it billed the current period (signup or renewal), else null. */
function currentPeriodInvoice(
  subscription: Stripe.Subscription,
  periodStart: number,
): Stripe.Invoice | null {
  const invoice = subscription.latest_invoice;
  if (!invoice || typeof invoice === 'string') return null;
  if (invoice.billing_reason !== 'subscription_create' && invoice.billing_reason !== 'subscription_cycle') {
    return null;
  }
  return invoice.created >= periodStart && invoice.subtotal > 0 ? invoice : null;
}

function discountTotal(invoice: Stripe.Invoice): number {
  return (invoice.total_discount_amounts ?? []).reduce((sum, entry) => sum + entry.amount, 0);
}

/** Account credit (a negative customer balance) the invoice used up. */
function creditApplied(invoice: Stripe.Invoice): number {
  return Math.max(0, (invoice.ending_balance ?? invoice.starting_balance) - invoice.starting_balance);
}

/**
 * `end` is the attached discount's end date, or the period end for a coupon
 * used up on the current period's invoice. A forever coupon never ends.
 */
function couponSummary(coupon: Stripe.Coupon, end: number | null): MoneyCoupon {
  return {
    name: coupon.name || coupon.id,
    percentOff: coupon.percent_off ?? null,
    amountOffCents: coupon.amount_off ?? null,
    duration: coupon.duration,
    endsAt: end && coupon.duration !== 'forever' ? new Date(end * 1000).toISOString() : null,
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
