import { PLAN_LIMITS, isPersonalTierAtLeast, normalizePersonalTier } from './billing.types';
import { activeCompTier, hasLiveSubscription, type PersonalBillingRow } from './personal-entitlement';

export const FREE_MONTH_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

export type FreeMonthPlan =
  /** Already pays for Pro or Enterprise: a credit worth a month of Pro comes off the next invoice. */
  | { kind: 'credit'; customerId: string; amountCents: number }
  /** Everyone else: Pro for `days`, added after any Pro comp they already have. */
  | { kind: 'comp'; compTier: 'pro'; compUntil: Date }
  /** A higher complimentary plan is already running, so a Pro month adds nothing. */
  | { kind: 'none' };

/**
 * How to give someone a free month of Pro (referral gifts, the /switch offer).
 * Paying Pro and Enterprise users get Stripe credit; Free users get a comp.
 */
export function planFreeMonth(
  billing: (PersonalBillingRow & { stripeCustomerId?: string | null }) | null,
  now: Date,
  days: number = FREE_MONTH_DAYS,
): FreeMonthPlan {
  const paidTier = normalizePersonalTier(billing?.currentTier) ?? 'free';
  if (
    billing?.stripeCustomerId &&
    hasLiveSubscription(billing) &&
    isPersonalTierAtLeast(paidTier, 'pro')
  ) {
    return {
      kind: 'credit',
      customerId: billing.stripeCustomerId,
      amountCents: PLAN_LIMITS.pro.priceCents,
    };
  }

  const comp = activeCompTier(billing, now);
  if (comp === 'enterprise') return { kind: 'none' };

  const from =
    comp === 'pro' && billing?.compUntil && billing.compUntil.getTime() > now.getTime()
      ? billing.compUntil
      : now;
  return { kind: 'comp', compTier: 'pro', compUntil: new Date(from.getTime() + days * DAY_MS) };
}
