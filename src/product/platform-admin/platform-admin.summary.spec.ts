import type Stripe from 'stripe';
import {
  fillWeeklySignups,
  moneyFromStripeSubscription,
  summarizeMoney,
  summarizeStripeMoney,
  summarizeTrialFees,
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

    const summary = summarizeStripeMoney([paying!, annual!, trial!, comped!], null);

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
    expect(summarizeStripeMoney([discounted!], null).monthlyCents).toBe(1_450);
  });

  it('names the plan the Stripe price sells', () => {
    const ultra = moneyFromStripeSubscription(
      subscription({ status: 'active', priceId: 'price_ultra', unitAmount: 9_900, quantity: 1, interval: 'month' }),
      options,
    );

    expect(ultra).toMatchObject({ tier: 'Pro', plan: 'Ultra', monthlyCents: 9_900 });
  });

  it('marks a trial that paid its trial fee and counts it apart from free trials', () => {
    const paidTrial = moneyFromStripeSubscription(
      subscription({
        status: 'trialing',
        unitAmount: 2_900,
        quantity: 1,
        interval: 'month',
        latestInvoice: { billing_reason: 'subscription_create', status: 'paid', subtotal: 200, amount_paid: 200 },
      }),
      options,
    );
    const freeTrial = moneyFromStripeSubscription(
      subscription({ status: 'trialing', unitAmount: 2_900, quantity: 1, interval: 'month' }),
      { ...options, id: 'org_free_trial' },
    );

    expect(paidTrial).toMatchObject({ status: 'trial', trialFeeCents: 200, monthlyCents: 0 });
    expect(freeTrial?.trialFeeCents).toBe(0);

    const summary = summarizeStripeMoney([paidTrial!, freeTrial!], null);
    expect(summary).toMatchObject({ trialingWorkspaces: 2, paidTrialWorkspaces: 1, monthlyCents: 0 });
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

describe('summarizeTrialFees', () => {
  function invoice(overrides: {
    customer: string;
    created: string;
    status?: Stripe.Invoice.Status;
    amountPaid: number;
    lines: Array<{ price: string; amount: number; discount?: number }>;
  }): Stripe.Invoice {
    return {
      id: 'in_' + overrides.customer,
      customer: overrides.customer,
      status: overrides.status ?? 'paid',
      amount_paid: overrides.amountPaid,
      created: Date.parse(overrides.created) / 1000,
      lines: {
        data: overrides.lines.map((line) => ({
          amount: line.amount,
          discount_amounts: line.discount ? [{ amount: line.discount, discount: 'di' }] : [],
          pricing: { price_details: { price: line.price } },
        })),
      },
    } as unknown as Stripe.Invoice;
  }

  it('sums collected trial fees this month and all time by distinct people', () => {
    const fees = summarizeTrialFees(
      [
        invoice({ customer: 'cus_a', created: '2026-11-21T00:00:00Z', amountPaid: 200, lines: [{ price: 'price_fee', amount: 200 }, { price: 'price_pro', amount: 0 }] }),
        invoice({ customer: 'cus_b', created: '2026-10-02T00:00:00Z', amountPaid: 3_100, lines: [{ price: 'price_fee', amount: 200 }, { price: 'price_pro', amount: 2_900 }] }),
        invoice({ customer: 'cus_c', created: '2026-11-05T00:00:00Z', amountPaid: 0, lines: [{ price: 'price_fee', amount: 200, discount: 200 }] }),
        invoice({ customer: 'cus_d', created: '2026-11-06T00:00:00Z', status: 'open', amountPaid: 0, lines: [{ price: 'price_fee', amount: 200 }] }),
        invoice({ customer: 'cus_e', created: '2026-11-07T00:00:00Z', amountPaid: 2_900, lines: [{ price: 'price_pro', amount: 2_900 }] }),
      ],
      'price_fee',
      new Date('2026-11-22T00:00:00Z'),
    );

    expect(fees).toEqual({ monthCents: 200, monthPeople: 1, allTimeCents: 400, allTimePeople: 2 });
  });
});
