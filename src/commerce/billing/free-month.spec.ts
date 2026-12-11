import { planFreeMonth } from './free-month';
import type { PersonalBillingRow } from './personal-entitlement';

const now = new Date('2026-11-10T12:00:00Z');
const day = 24 * 60 * 60 * 1000;

function row(patch: Partial<PersonalBillingRow & { stripeCustomerId: string | null }> = {}) {
  return {
    stripeSubscriptionId: null,
    status: null,
    currentTier: 'free',
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialUsedAt: null,
    trialEndsAt: null,
    compTier: null,
    compUntil: null,
    pendingTier: null,
    pendingEffectiveAt: null,
    stripeCustomerId: null,
    ...patch,
  } as PersonalBillingRow & { stripeCustomerId: string | null };
}

describe('planFreeMonth', () => {
  it('gives a free user 30 days of Pro from now', () => {
    expect(planFreeMonth(null, now)).toEqual({
      kind: 'comp',
      compTier: 'pro',
      compUntil: new Date(now.getTime() + 30 * day),
    });
  });

  it('adds the month after a Pro comp that is still running', () => {
    const until = new Date(now.getTime() + 10 * day);
    const plan = planFreeMonth(row({ compTier: 'pro', compUntil: until }), now);
    expect(plan).toEqual({ kind: 'comp', compTier: 'pro', compUntil: new Date(until.getTime() + 30 * day) });
  });

  it('starts from now when the old comp has ended', () => {
    const plan = planFreeMonth(row({ compTier: 'pro', compUntil: new Date(now.getTime() - day) }), now);
    expect(plan).toEqual({ kind: 'comp', compTier: 'pro', compUntil: new Date(now.getTime() + 30 * day) });
  });

  it('gives a legacy Lite row a Pro comp, since Lite normalizes to Free', () => {
    const plan = planFreeMonth(
      row({ stripeSubscriptionId: 'sub_1', status: 'active', currentTier: 'lite', stripeCustomerId: 'cus_1' }),
      now,
    );
    expect(plan.kind).toBe('comp');
  });

  it('gives a paying Pro, Enterprise, or legacy Ultra subscriber a month of Pro as Stripe credit', () => {
    for (const tier of ['pro', 'enterprise', 'ultra']) {
      const plan = planFreeMonth(
        row({ stripeSubscriptionId: 'sub_1', status: 'active', currentTier: tier, stripeCustomerId: 'cus_1' }),
        now,
      );
      expect(plan).toEqual({ kind: 'credit', customerId: 'cus_1', amountCents: 2900 });
    }
  });

  it('adds nothing while an Enterprise comp is running', () => {
    const plan = planFreeMonth(row({ compTier: 'enterprise', compUntil: new Date(now.getTime() + day) }), now);
    expect(plan).toEqual({ kind: 'none' });
  });
});
