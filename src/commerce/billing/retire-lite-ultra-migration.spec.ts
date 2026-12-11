import {
  buildLiteRetirementEmail,
  formatRetireMigrationTable,
  planRetireLiteUltraMigration,
  type RetireMigrationChange,
  type RetireStripeSubscription,
  type RetireUserBillingRow,
} from './retire-lite-ultra-migration';

const NOW = new Date('2026-12-11T18:00:00.000Z');
const RENEWAL = new Date('2026-12-28T00:00:00.000Z');
const PRICES = {
  litePriceId: 'price_lite',
  ultraPriceId: 'price_ultra',
  proPriceId: 'price_pro_v2',
};

function row(overrides: Partial<RetireUserBillingRow> = {}): RetireUserBillingRow {
  return {
    userId: 'u_1',
    email: 'user@example.com',
    name: 'Ada Lovelace',
    stripeCustomerId: null,
    stripeSubscriptionId: null,
    stripePriceId: null,
    status: null,
    currentTier: 'free',
    currentPeriodEnd: null,
    cancelAtPeriodEnd: false,
    pendingTier: null,
    pendingEffectiveAt: null,
    compTier: null,
    compUntil: null,
    lifetimeTier: null,
    liteMigratedAt: null,
    ...overrides,
  };
}

function sub(overrides: Partial<RetireStripeSubscription> = {}): RetireStripeSubscription {
  return {
    id: 'sub_1',
    status: 'active',
    customerId: 'cus_1',
    userId: 'u_1',
    priceId: 'price_lite',
    currentPeriodEnd: RENEWAL,
    scheduleId: null,
    ...overrides,
  };
}

function applyRowUpdate(
  existing: RetireUserBillingRow,
  changes: RetireMigrationChange[],
): RetireUserBillingRow {
  const update = changes.find((c) => c.kind === 'user_billing' && c.userId === existing.userId);
  if (!update || update.kind !== 'user_billing') return existing;
  return { ...existing, ...update.values };
}

describe('planRetireLiteUltraMigration', () => {
  describe('Lite customers', () => {
    it('cancels live Lite Stripe subscription, moves user to Free, stamps liteMigratedAt, and schedules email', () => {
      const liteUser = row({
        userId: 'u_lite',
        email: 'lite@example.com',
        name: 'Grace Hopper',
        stripeCustomerId: 'cus_lite',
        stripeSubscriptionId: 'sub_lite',
        stripePriceId: 'price_lite',
        status: 'active',
        currentTier: 'lite',
        currentPeriodEnd: RENEWAL,
        cancelAtPeriodEnd: false,
      });
      const liteSub = sub({
        id: 'sub_lite',
        customerId: 'cus_lite',
        userId: 'u_lite',
        priceId: 'price_lite',
      });

      const changes = planRetireLiteUltraMigration({
        rows: [liteUser],
        stripeSubscriptions: [liteSub],
        prices: PRICES,
        now: NOW,
      });

      expect(changes).toContainEqual({
        kind: 'cancel_subscription',
        action: 'cancel',
        userId: 'u_lite',
        email: 'lite@example.com',
        subscriptionId: 'sub_lite',
        status: 'active',
        note: 'retire Lite plan: cancel Stripe subscription immediately',
      });

      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          userId: 'u_lite',
          values: {
            currentTier: 'free',
            status: 'canceled',
            stripeSubscriptionId: null,
            stripePriceId: null,
            currentPeriodEnd: null,
            cancelAtPeriodEnd: false,
            pendingTier: null,
            pendingEffectiveAt: null,
            compTier: null,
            compUntil: null,
            lifetimeTier: null,
            liteMigratedAt: NOW,
          },
        }),
      );

      expect(changes).toContainEqual({
        kind: 'send_email',
        action: 'send',
        userId: 'u_lite',
        email: 'lite@example.com',
        name: 'Grace Hopper',
        note: 'Lite retirement & Pro resubscribe notice',
      });

      // Re-running after apply is a complete no-op and never sends a second email.
      const updatedRow = applyRowUpdate(liteUser, changes);
      const rerun = planRetireLiteUltraMigration({
        rows: [updatedRow],
        stripeSubscriptions: [],
        prices: PRICES,
        now: new Date(NOW.getTime() + 60_000),
      });
      expect(rerun).toEqual([]);
    });

    it('never re-emails or overwrites liteMigratedAt when already stamped', () => {
      const earlier = new Date('2026-12-10T00:00:00.000Z');
      const liteUser = row({
        userId: 'u_lite_done',
        email: 'done@example.com',
        currentTier: 'lite',
        status: 'active',
        stripeSubscriptionId: 'sub_lite_done',
        liteMigratedAt: earlier,
      });

      const changes = planRetireLiteUltraMigration({
        rows: [liteUser],
        stripeSubscriptions: [
          sub({ id: 'sub_lite_done', userId: 'u_lite_done', priceId: 'price_lite' }),
        ],
        prices: PRICES,
        now: NOW,
        stripeChecked: true,
      });

      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          values: expect.objectContaining({
            currentTier: 'free',
            status: 'canceled',
            liteMigratedAt: earlier,
          }),
        }),
      );
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'send_email',
          action: 'skip',
          userId: 'u_lite_done',
        }),
      );
    });

    it('normalizes already-canceled Lite DB rows without stamping liteMigratedAt or emailing', () => {
      const staleCanceled = row({
        userId: 'u_canceled_lite',
        email: 'canceled@example.com',
        currentTier: 'lite',
        status: 'canceled',
        stripeSubscriptionId: 'sub_old_lite',
        stripePriceId: 'price_lite',
      });

      const changes = planRetireLiteUltraMigration({
        rows: [staleCanceled],
        stripeSubscriptions: [],
        prices: PRICES,
        now: NOW,
        stripeChecked: true,
      });

      expect(changes.some((c) => c.kind === 'cancel_subscription')).toBe(false);
      expect(changes.some((c) => c.kind === 'send_email')).toBe(false);
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          values: expect.objectContaining({
            currentTier: 'free',
            status: 'canceled',
            stripeSubscriptionId: null,
            stripePriceId: null,
            liteMigratedAt: null,
          }),
        }),
      );
    });

    it('does not attempt to cancel or email a stale Lite DB row when Stripe confirms it is already canceled', () => {
      const staleRow = row({
        userId: 'u_stale',
        email: 'stale@example.com',
        stripeCustomerId: 'cus_stale',
        stripeSubscriptionId: 'sub_stale',
        stripePriceId: 'price_lite',
        status: 'active',
        currentTier: 'lite',
      });

      const changes = planRetireLiteUltraMigration({
        rows: [staleRow],
        stripeSubscriptions: [
          sub({
            id: 'sub_stale',
            customerId: 'cus_stale',
            userId: 'u_stale',
            priceId: 'price_lite',
            status: 'canceled',
          }),
        ],
        prices: PRICES,
        now: NOW,
        stripeChecked: true,
      });

      expect(changes.some((c) => c.kind === 'cancel_subscription')).toBe(false);
      expect(changes.some((c) => c.kind === 'send_email')).toBe(false);
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          values: expect.objectContaining({
            currentTier: 'free',
            status: 'canceled',
            stripeSubscriptionId: null,
            liteMigratedAt: null,
          }),
        }),
      );
    });

    it('cancels a stray live Lite Stripe sub without clobbering a concurrent live Pro DB subscription or emailing', () => {
      const proWithStrayLite = row({
        userId: 'u_pro_stray',
        email: 'pro-stray@example.com',
        stripeCustomerId: 'cus_pro_stray',
        stripeSubscriptionId: 'sub_pro_live',
        stripePriceId: 'price_pro_v2',
        status: 'active',
        currentTier: 'pro',
        currentPeriodEnd: RENEWAL,
      });
      const strayLiteSub = sub({
        id: 'sub_stray_lite',
        customerId: 'cus_pro_stray',
        userId: 'u_pro_stray',
        priceId: 'price_lite',
        status: 'active',
      });

      const changes = planRetireLiteUltraMigration({
        rows: [proWithStrayLite],
        stripeSubscriptions: [strayLiteSub],
        prices: PRICES,
        now: NOW,
        stripeChecked: true,
      });

      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'cancel_subscription',
          action: 'cancel',
          subscriptionId: 'sub_stray_lite',
        }),
      );
      expect(changes.some((c) => c.kind === 'send_email')).toBe(false);
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'unchanged',
          values: expect.objectContaining({
            currentTier: 'pro',
            status: 'active',
            stripeSubscriptionId: 'sub_pro_live',
            stripePriceId: 'price_pro_v2',
            currentPeriodEnd: RENEWAL,
            liteMigratedAt: null,
          }),
        }),
      );
    });

    it('respects --skip-emails while still canceling and updating DB', () => {
      const liteUser = row({
        userId: 'u_lite',
        email: 'lite@example.com',
        currentTier: 'lite',
        stripeSubscriptionId: 'sub_lite',
        status: 'trialing',
      });
      const changes = planRetireLiteUltraMigration({
        rows: [liteUser],
        stripeSubscriptions: [sub({ id: 'sub_lite', userId: 'u_lite', status: 'trialing' })],
        prices: PRICES,
        now: NOW,
        skipEmails: true,
      });

      expect(changes.some((c) => c.kind === 'cancel_subscription')).toBe(true);
      expect(changes.some((c) => c.kind === 'user_billing' && c.action === 'update')).toBe(true);
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'send_email',
          action: 'skip',
          note: 'skipped (--skip-emails)',
        }),
      );
    });

    it('clears Lite comp without touching a live Pro subscription', () => {
      const proWithLiteComp = row({
        userId: 'u_pro',
        email: 'pro@example.com',
        currentTier: 'pro',
        status: 'active',
        stripeSubscriptionId: 'sub_pro',
        stripePriceId: 'price_pro_v2',
        compTier: 'lite',
        compUntil: new Date('2027-01-01T00:00:00.000Z'),
      });

      const changes = planRetireLiteUltraMigration({
        rows: [proWithLiteComp],
        stripeSubscriptions: [],
        prices: PRICES,
        now: NOW,
      });

      expect(changes.some((c) => c.kind === 'cancel_subscription')).toBe(false);
      expect(changes.some((c) => c.kind === 'send_email')).toBe(false);
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          values: expect.objectContaining({
            currentTier: 'pro',
            stripeSubscriptionId: 'sub_pro',
            compTier: null,
            compUntil: null,
            liteMigratedAt: null,
          }),
        }),
      );
    });

    it('clears expired Lite comp silently without stamping liteMigratedAt or emailing', () => {
      const expired = row({
        userId: 'u_exp',
        email: 'exp@example.com',
        currentTier: 'free',
        compTier: 'lite',
        compUntil: new Date('2026-11-01T00:00:00.000Z'),
      });

      const changes = planRetireLiteUltraMigration({
        rows: [expired],
        stripeSubscriptions: [],
        prices: PRICES,
        now: NOW,
      });

      expect(changes.some((c) => c.kind === 'send_email')).toBe(false);
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          values: expect.objectContaining({
            compTier: null,
            compUntil: null,
            liteMigratedAt: null,
          }),
        }),
      );
    });
  });

  describe('Ultra customers', () => {
    it('schedules switch to Pro ($29/mo) at renewal and updates user_billing idempotently', () => {
      const ultraUser = row({
        userId: 'u_ultra',
        email: 'ultra@example.com',
        stripeCustomerId: 'cus_ultra',
        stripeSubscriptionId: 'sub_ultra',
        stripePriceId: 'price_ultra',
        status: 'active',
        currentTier: 'ultra',
        currentPeriodEnd: RENEWAL,
      });
      const ultraSub = sub({
        id: 'sub_ultra',
        customerId: 'cus_ultra',
        userId: 'u_ultra',
        priceId: 'price_ultra',
        currentPeriodEnd: RENEWAL,
      });

      const first = planRetireLiteUltraMigration({
        rows: [ultraUser],
        stripeSubscriptions: [ultraSub],
        prices: PRICES,
        now: NOW,
      });

      expect(first).toContainEqual({
        kind: 'subscription_schedule',
        action: 'create',
        userId: 'u_ultra',
        email: 'ultra@example.com',
        subscriptionId: 'sub_ultra',
        fromTier: 'ultra',
        toTier: 'pro',
        toPriceId: 'price_pro_v2',
        effectiveAt: RENEWAL,
        note: 'switch Ultra to Pro ($29/mo) at renewal, quantity 1',
      });

      expect(first).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          userId: 'u_ultra',
          values: expect.objectContaining({
            currentTier: 'pro',
            pendingTier: 'pro',
            pendingEffectiveAt: RENEWAL,
            liteMigratedAt: null,
          }),
        }),
      );
      expect(first.some((c) => c.kind === 'send_email')).toBe(false);

      // Re-run after applying schedule + DB update: schedule is skipped, DB is unchanged.
      const updatedRow = applyRowUpdate(ultraUser, first);
      const rerun = planRetireLiteUltraMigration({
        rows: [updatedRow],
        stripeSubscriptions: [{ ...ultraSub, scheduleId: 'sub_sched_1' }],
        prices: PRICES,
        now: NOW,
      });
      expect(rerun).toContainEqual(
        expect.objectContaining({
          kind: 'subscription_schedule',
          action: 'skip',
          note: 'already has schedule sub_sched_1',
        }),
      );
      expect(rerun).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'unchanged',
          changedFields: [],
        }),
      );
    });

    it('migrates Ultra compTier to Pro while preserving compUntil', () => {
      const until = new Date('2027-06-01T00:00:00.000Z');
      const ultraComp = row({
        userId: 'u_ucomp',
        email: 'ucomp@example.com',
        compTier: 'ultra',
        compUntil: until,
      });

      const changes = planRetireLiteUltraMigration({
        rows: [ultraComp],
        stripeSubscriptions: [],
        prices: PRICES,
        now: NOW,
      });

      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          values: expect.objectContaining({
            currentTier: 'free',
            compTier: 'pro',
            compUntil: until,
          }),
        }),
      );
    });

    it('skips creating a Pro renewal schedule when Ultra is already set to cancel at period end', () => {
      const cancelingUltra = row({
        userId: 'u_ultra_cancel',
        email: 'ultracancel@example.com',
        stripeCustomerId: 'cus_uc',
        stripeSubscriptionId: 'sub_uc',
        stripePriceId: 'price_ultra',
        status: 'active',
        currentTier: 'ultra',
        currentPeriodEnd: RENEWAL,
        cancelAtPeriodEnd: true,
      });
      const ultraSub = sub({
        id: 'sub_uc',
        customerId: 'cus_uc',
        userId: 'u_ultra_cancel',
        priceId: 'price_ultra',
        currentPeriodEnd: RENEWAL,
        cancelAtPeriodEnd: true,
      });

      const changes = planRetireLiteUltraMigration({
        rows: [cancelingUltra],
        stripeSubscriptions: [ultraSub],
        prices: PRICES,
        now: NOW,
        stripeChecked: true,
      });

      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'subscription_schedule',
          action: 'skip',
          subscriptionId: 'sub_uc',
          note: 'subscription already set to cancel at period end',
        }),
      );
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          values: expect.objectContaining({
            currentTier: 'pro',
            pendingTier: null,
            pendingEffectiveAt: null,
          }),
        }),
      );
    });

    it('emits a manual review item instead of scheduling when Ultra current_period_end is missing', () => {
      const noPeriodEnd = row({
        userId: 'u_ultra_no_end',
        email: 'noend@example.com',
        stripeCustomerId: 'cus_ne',
        stripeSubscriptionId: 'sub_ne',
        stripePriceId: 'price_ultra',
        status: 'active',
        currentTier: 'ultra',
        currentPeriodEnd: null,
      });
      const ultraSub = sub({
        id: 'sub_ne',
        customerId: 'cus_ne',
        userId: 'u_ultra_no_end',
        priceId: 'price_ultra',
        currentPeriodEnd: null,
      });

      const changes = planRetireLiteUltraMigration({
        rows: [noPeriodEnd],
        stripeSubscriptions: [ultraSub],
        prices: PRICES,
        now: NOW,
        stripeChecked: true,
      });

      expect(changes.some((c) => c.kind === 'subscription_schedule')).toBe(false);
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'review',
          userId: 'u_ultra_no_end',
          note: expect.stringContaining('missing current_period_end'),
        }),
      );
    });

    it('normalizes a stale Ultra DB row without scheduling when Stripe confirms it is already canceled', () => {
      const staleUltra = row({
        userId: 'u_ultra_stale',
        email: 'ultrastale@example.com',
        stripeCustomerId: 'cus_us',
        stripeSubscriptionId: 'sub_us',
        stripePriceId: 'price_ultra',
        status: 'active',
        currentTier: 'ultra',
      });

      const changes = planRetireLiteUltraMigration({
        rows: [staleUltra],
        stripeSubscriptions: [
          sub({
            id: 'sub_us',
            customerId: 'cus_us',
            userId: 'u_ultra_stale',
            priceId: 'price_ultra',
            status: 'canceled',
          }),
        ],
        prices: PRICES,
        now: NOW,
        stripeChecked: true,
      });

      expect(changes.some((c) => c.kind === 'subscription_schedule')).toBe(false);
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          values: expect.objectContaining({
            currentTier: 'free',
            status: 'canceled',
            stripeSubscriptionId: null,
            pendingTier: null,
          }),
        }),
      );
    });
  });

  describe('AppSumo lifetime users', () => {
    it.each(['lite', 'ultra'] as const)(
      'upgrades AppSumo lifetimeTier=%s to Pro without canceling, emailing, or setting liteMigratedAt',
      (legacyLifetime) => {
        const appsumoUser = row({
          userId: 'u_as',
          email: 'appsumo@example.com',
          currentTier: 'free',
          lifetimeTier: legacyLifetime,
        });

        const changes = planRetireLiteUltraMigration({
          rows: [appsumoUser],
          stripeSubscriptions: [],
          prices: PRICES,
          now: NOW,
        });

        expect(changes).toHaveLength(1);
        expect(changes[0]).toMatchObject({
          kind: 'user_billing',
          action: 'update',
          userId: 'u_as',
          values: expect.objectContaining({
            currentTier: 'free',
            lifetimeTier: 'pro',
            liteMigratedAt: null,
          }),
        });
      },
    );

    it('cancels a separate paid Lite sub while upgrading AppSumo lifetimeTier to Pro without stamping liteMigratedAt or emailing', () => {
      const comboUser = row({
        userId: 'u_combo',
        email: 'combo@example.com',
        stripeCustomerId: 'cus_combo',
        stripeSubscriptionId: 'sub_combo_lite',
        stripePriceId: 'price_lite',
        status: 'active',
        currentTier: 'lite',
        lifetimeTier: 'lite',
      });
      const comboSub = sub({
        id: 'sub_combo_lite',
        customerId: 'cus_combo',
        userId: 'u_combo',
        priceId: 'price_lite',
      });

      const changes = planRetireLiteUltraMigration({
        rows: [comboUser],
        stripeSubscriptions: [comboSub],
        prices: PRICES,
        now: NOW,
        stripeChecked: true,
      });

      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'cancel_subscription',
          subscriptionId: 'sub_combo_lite',
        }),
      );
      expect(changes.some((c) => c.kind === 'send_email')).toBe(false);
      expect(changes).toContainEqual(
        expect.objectContaining({
          kind: 'user_billing',
          action: 'update',
          values: expect.objectContaining({
            currentTier: 'free',
            status: 'canceled',
            lifetimeTier: 'pro',
            liteMigratedAt: null,
          }),
        }),
      );
    });
  });

  describe('orphan subscriptions and unaffected rows', () => {
    it('flags live Stripe Lite/Ultra subscriptions with no matching DB row for review', () => {
      const changes = planRetireLiteUltraMigration({
        rows: [
          row({ userId: 'u_free', email: 'free@example.com', currentTier: 'free' }),
          row({ userId: 'u_pro', email: 'pro@example.com', currentTier: 'pro', status: 'active' }),
          row({ userId: 'u_ent', email: 'ent@example.com', currentTier: 'enterprise', status: 'active' }),
        ],
        stripeSubscriptions: [
          sub({ id: 'sub_orphan_lite', customerId: 'cus_x', userId: null, priceId: 'price_lite' }),
        ],
        prices: PRICES,
        now: NOW,
      });

      expect(changes).toEqual([
        {
          kind: 'review',
          userId: '-',
          email: '-',
          note: 'Live Stripe Lite subscription sub_orphan_lite (active, customer cus_x) has no matching user_billing row',
        },
      ]);
    });
  });

  describe('email copy and summary table', () => {
    it('builds the Lite retirement email with key details and escapes HTML in names', () => {
      const email = buildLiteRetirementEmail({ name: 'Ada <Admin> Lovelace' });
      expect(email.subject).toContain('Lite');
      expect(email.text).toContain('Hi Ada,');
      expect(email.text).toContain('$29/month');
      expect(email.text).toContain('Unlimited meeting');
      expect(email.text).toContain('100 minutes/month of Obvee');
      expect(email.text).toContain('unlimited Flow dictation');
      expect(email.text).toContain('https://collabute.ai/pricing');
      expect(email.text).toContain('collabute://settings/billing');

      const escaped = buildLiteRetirementEmail({ name: '<script>' });
      expect(escaped.html).toContain('&lt;script&gt;');
      expect(escaped.html).not.toContain('<script>');
    });

    it('formats a readable table and handles empty plans', () => {
      expect(formatRetireMigrationTable([])).toContain('Nothing to migrate');

      const changes = planRetireLiteUltraMigration({
        rows: [
          row({
            userId: 'u_lite',
            email: 'lite@example.com',
            currentTier: 'lite',
            stripeSubscriptionId: 'sub_l1',
            status: 'active',
          }),
        ],
        stripeSubscriptions: [sub({ id: 'sub_l1', userId: 'u_lite', priceId: 'price_lite' })],
        prices: PRICES,
        now: NOW,
      });
      const table = formatRetireMigrationTable(changes);
      expect(table).toContain('cancel_sub');
      expect(table).toContain('user_billing');
      expect(table).toContain('email');
      expect(table).toContain('lite@example.com');
    });
  });
});
