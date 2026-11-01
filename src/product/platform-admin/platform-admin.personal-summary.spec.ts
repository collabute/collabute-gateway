import { summarizePersonalPlans, type PersonalPlanRow } from './platform-admin.summary';

const NOW = new Date('2026-11-15T00:00:00.000Z');

function row(overrides: Partial<PersonalPlanRow>): PersonalPlanRow {
  return {
    currentTier: 'free',
    status: null,
    stripeSubscriptionId: null,
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    trialUsedAt: null,
    trialEndsAt: null,
    compTier: null,
    compUntil: null,
    ...overrides,
  };
}

describe('summarizePersonalPlans', () => {
  it('counts users by tier and adds flat MRR to credit revenue', () => {
    const summary = summarizePersonalPlans({
      totalUsers: 10,
      rows: [
        row({ currentTier: 'lite', status: 'active', stripeSubscriptionId: 'sub_1' }),
        row({ currentTier: 'pro', status: 'active', stripeSubscriptionId: 'sub_2' }),
        row({ currentTier: 'ultra', status: 'active', stripeSubscriptionId: 'sub_3' }),
        row({ currentTier: 'pro', status: 'trialing', stripeSubscriptionId: 'sub_4' }),
        row({ compTier: 'pro', compUntil: new Date('2026-12-01T00:00:00.000Z') }),
        row({ compTier: 'pro', compUntil: new Date('2026-11-01T00:00:00.000Z') }),
        row({}),
      ],
      creditSecondsSold30d: 1_800,
      now: NOW,
    });

    expect(summary).toEqual({
      usersByTier: { free: 5, lite: 1, pro: 3, ultra: 1 },
      payingUsers: 3,
      trialingUsers: 1,
      compedUsers: 1,
      subscriptionMonthlyCents: 900 + 2_900 + 9_900,
      creditRevenueCents30d: 1_500,
      monthlyCents: 900 + 2_900 + 9_900 + 1_500,
    });
  });
});
