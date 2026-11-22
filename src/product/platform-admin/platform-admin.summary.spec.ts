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

const PERIOD_START = Date.parse('2026-10-01T00:00:00.000Z') / 1000;
const PERIOD_END = Date.parse('2026-11-01T00:00:00.000Z') / 1000;

function subscription(overrides: {
  status: Stripe.Subscription.Status;
  priceId?: string;
  unitAmount: number;
  quantity: number;
  interval: 'month' | 'year';
  percentOff?: number;
  latestInvoice?: Partial<Stripe.Invoice>;
}): Stripe.Subscription {
  return {
    id: 'sub_test',
    status: overrides.status,
    customer: 'cus_test',
    discounts: overrides.percentOff
      ? [
          {
            id: 'di_test',
            end: null,
            coupon: {
              id: 'perk',
              name: 'Perk',
              percent_off: overrides.percentOff,
              amount_off: null,
              duration: 'forever',
            },
          },
        ]
      : [],
    latest_invoice: overrides.latestInvoice
      ? {
          billing_reason: 'subscription_cycle',
          created: PERIOD_START,
          discounts: [],
          total_discount_amounts: [],
          starting_balance: 0,
          ending_balance: 0,
          ...overrides.latestInvoice,
        }
      : null,
    items: {
      data: [
        {
          current_period_start: PERIOD_START,
          current_period_end: PERIOD_END,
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
    planNames: new Map([
      ['price_business_annual', 'Business'],
      ['price_ultra', 'Ultra'],
    ]),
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

    expect(annual).toMatchObject({ tier: 'Business', plan: 'Business', interval: 'annual', seats: 2 });
    expect(paying?.plan).toBe('Pro');
    expect(trial?.status).toBe('trial');
    expect(comped).toMatchObject({ status: 'comped', monthlyCents: 0 });

    const summary = summarizeStripeMoney([paying!, annual!, trial!, comped!]);

    expect(summary.source).toBe('stripe');
    expect(summary.payingWorkspaces).toBe(2);
    expect(summary.trialingWorkspaces).toBe(1);
    expect(summary.compedWorkspaces).toBe(1);
    expect(summary.seats).toBe(3);
    expect(summary.monthlyCents).toBe(2_400 + Math.round((29_900 * 2) / 12));
  });

  it('counts a subscription whose period a one-time coupon covered as comped until the period ends', () => {
    const covered = moneyFromStripeSubscription(
      subscription({
        status: 'active',
        unitAmount: 2_900,
        quantity: 1,
        interval: 'month',
        latestInvoice: {
          subtotal: 2_900,
          amount_due: 0,
          total_discount_amounts: [{ amount: 2_900, discount: 'di_once' }],
          discounts: [
            {
              id: 'di_once',
              end: null,
              coupon: { id: 'hack', name: 'Hackathon', percent_off: null, amount_off: 20_000, duration: 'once' },
            } as unknown as Stripe.Discount,
          ],
        },
      }),
      options,
    );

    expect(covered).toMatchObject({
      status: 'comped',
      monthlyCents: 0,
      listMonthlyCents: 2_900,
      coupon: { name: 'Hackathon', duration: 'once', endsAt: '2026-11-01T00:00:00.000Z' },
    });
  });

  it('counts a period covered by account credit as comped without a coupon', () => {
    const credited = moneyFromStripeSubscription(
      subscription({
        status: 'active',
        unitAmount: 2_900,
        quantity: 1,
        interval: 'month',
        latestInvoice: { subtotal: 2_900, amount_due: 0 },
      }),
      options,
    );

    expect(credited).toMatchObject({ status: 'comped', monthlyCents: 0, coupon: null });
  });

  it('takes partly applied account credit off the amount charged', () => {
    const credited = moneyFromStripeSubscription(
      subscription({
        status: 'active',
        unitAmount: 2_900,
        quantity: 1,
        interval: 'month',
        latestInvoice: { subtotal: 2_900, amount_due: 1_900, starting_balance: -1_000, ending_balance: 0 },
      }),
      options,
    );

    expect(credited).toMatchObject({ status: 'paying', monthlyCents: 1_900 });
  });

  it('counts a partly discounted subscription as paying at the amount charged', () => {
    const discounted = moneyFromStripeSubscription(
      subscription({
        status: 'active',
        unitAmount: 2_900,
        quantity: 1,
        interval: 'month',
        percentOff: 50,
        latestInvoice: {
          subtotal: 2_900,
          amount_due: 1_450,
          total_discount_amounts: [{ amount: 1_450, discount: 'di_test' }],
        },
      }),
      options,
    );

    expect(discounted).toMatchObject({
      status: 'paying',
      monthlyCents: 1_450,
      listMonthlyCents: 2_900,
      coupon: { name: 'Perk', percentOff: 50, endsAt: null },
    });
    expect(summarizeStripeMoney([discounted!]).monthlyCents).toBe(1_450);
  });

  it('names the plan the Stripe price sells', () => {
    const ultra = moneyFromStripeSubscription(
      subscription({ status: 'active', priceId: 'price_ultra', unitAmount: 9_900, quantity: 1, interval: 'month' }),
      options,
    );

    expect(ultra).toMatchObject({ tier: 'Pro', plan: 'Ultra', monthlyCents: 9_900 });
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
