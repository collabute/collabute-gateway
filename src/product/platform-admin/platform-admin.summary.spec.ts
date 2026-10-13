import type Stripe from 'stripe';
import {
  fillWeeklySignups,
  moneyFromStripeSubscription,
  summarizeMoney,
  summarizeStripeMoney,
} from './platform-admin.summary';

describe('summarizeMoney', () => {
  it('counts only active paid rows as paying and keeps trials separate', () => {
    const summary = summarizeMoney([
      {
        organizationId: 'org_north',
        organizationName: 'North',
        tier: 'small_teams',
        interval: 'monthly',
        seats: 3,
        status: 'active',
      },
      {
        organizationId: 'org_south',
        organizationName: 'South',
        tier: 'big_teams',
        interval: 'annual',
        seats: 2,
        status: 'trialing',
      },
      {
        organizationId: 'org_free',
        organizationName: 'Free',
        tier: 'free',
        interval: 'monthly',
        seats: 1,
        status: 'active',
      },
      {
        organizationId: 'org_canceled',
        organizationName: 'Canceled',
        tier: 'small_teams',
        interval: 'monthly',
        seats: 4,
        status: 'canceled',
      },
    ]);

    expect(summary.source).toBe('database');
    expect(summary.payingWorkspaces).toBe(1);
    expect(summary.trialingWorkspaces).toBe(1);
    expect(summary.seats).toBe(3);
    expect(summary.monthlyCents).toBe(3 * 2_400);
    expect(summary.workspaces.map((workspace) => [workspace.name, workspace.status])).toEqual([
      ['North', 'paying'],
      ['South', 'trial'],
    ]);
  });
});

function subscription(overrides: {
  status: Stripe.Subscription.Status;
  priceId?: string;
  unitAmount: number;
  quantity: number;
  interval: 'month' | 'year';
  percentOff?: number;
}): Stripe.Subscription {
  return {
    id: 'sub_test',
    status: overrides.status,
    customer: 'cus_test',
    discounts: overrides.percentOff
      ? [{ id: 'di_test', end: null, coupon: { percent_off: overrides.percentOff, amount_off: null } }]
      : [],
    items: {
      data: [
        {
          quantity: overrides.quantity,
          price: {
            id: overrides.priceId ?? 'price_pro',
            lookup_key: null,
            unit_amount: overrides.unitAmount,
            recurring: { interval: overrides.interval, interval_count: 1 },
          },
        },
      ],
    },
  } as unknown as Stripe.Subscription;
}

describe('summarizeStripeMoney', () => {
  const options = {
    id: 'org_test',
    name: 'Test',
    businessPriceIds: new Set(['price_business_annual']),
    now: new Date('2026-10-13T00:00:00.000Z'),
  };

  it('counts charged subscriptions as paying and leaves trials and comps out of revenue', () => {
    const paying = moneyFromStripeSubscription(
      subscription({ status: 'active', unitAmount: 2_400, quantity: 1, interval: 'month' }),
      options,
    );
    const annual = moneyFromStripeSubscription(
      subscription({
        status: 'active',
        priceId: 'price_business_annual',
        unitAmount: 29_900,
        quantity: 2,
        interval: 'year',
      }),
      { ...options, id: 'org_annual' },
    );
    const trial = moneyFromStripeSubscription(
      subscription({ status: 'trialing', unitAmount: 2_400, quantity: 3, interval: 'month' }),
      { ...options, id: 'org_trial' },
    );
    const comped = moneyFromStripeSubscription(
      subscription({
        status: 'active',
        unitAmount: 2_400,
        quantity: 1,
        interval: 'month',
        percentOff: 100,
      }),
      { ...options, id: 'org_comped' },
    );

    expect(annual).toMatchObject({ tier: 'Business', interval: 'annual', seats: 2 });
    expect(trial?.status).toBe('trial');
    expect(comped).toMatchObject({ status: 'comped', monthlyCents: 0 });

    const summary = summarizeStripeMoney([paying!, annual!, trial!, comped!]);

    expect(summary.source).toBe('stripe');
    expect(summary.payingWorkspaces).toBe(2);
    expect(summary.trialingWorkspaces).toBe(1);
    expect(summary.seats).toBe(3);
    expect(summary.monthlyCents).toBe(2_400 + Math.round((29_900 * 2) / 12));
  });

  it('ignores canceled subscriptions', () => {
    expect(
      moneyFromStripeSubscription(
        subscription({ status: 'canceled', unitAmount: 2_400, quantity: 1, interval: 'month' }),
        options,
      ),
    ).toBeNull();
  });
});

describe('fillWeeklySignups', () => {
  it('returns eight weeks and fills missing weeks with zero', () => {
    const trend = fillWeeklySignups(
      [{ week: '2026-09-28', count: 4 }],
      new Date('2026-10-02T12:00:00.000Z'),
    );

    expect(trend).toHaveLength(8);
    expect(trend.at(-1)).toEqual({ week: '2026-09-28', signups: 4 });
    expect(trend[0]?.signups).toBe(0);
  });
});
