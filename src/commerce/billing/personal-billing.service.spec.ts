import { ForbiddenException, HttpException } from '@nestjs/common';
import type Stripe from 'stripe';
import { EntitlementCacheService } from './entitlement-cache.service';
import { PersonalBillingService } from './personal-billing.service';
import { FakePersonalBillingStore } from './personal-billing.store.fake';
import type { PersonalBillingStore } from './personal-billing.store';

const PRICES: Record<string, string> = {
  STRIPE_LITE_MONTHLY_PRICE_ID: 'price_lite',
  STRIPE_PRO_MONTHLY_PRICE_ID_V2: 'price_pro',
  STRIPE_ULTRA_MONTHLY_PRICE_ID: 'price_ultra',
  STRIPE_OBVEE_CREDITS_PRICE_ID: 'price_credits',
  STRIPE_TRIAL_FEE_PRICE_ID: 'price_trial_fee',
  STRIPE_PRO_MONTHLY_PRICE_ID: 'price_legacy_teams',
  STRIPE_BUSINESS_MONTHLY_PRICE_ID: 'price_legacy_business',
};

const USER = { id: 'user_1', email: 'person@example.com', name: 'Person' };

function subscription(overrides: Partial<Stripe.Subscription> & { priceId?: string } = {}) {
  const { priceId = 'price_pro', ...rest } = overrides;
  return {
    id: 'sub_1',
    customer: 'cus_1',
    status: 'active',
    cancel_at_period_end: false,
    trial_start: null,
    trial_end: null,
    metadata: {},
    items: {
      data: [
        {
          id: 'si_1',
          price: { id: priceId },
          quantity: 1,
          current_period_end: Date.UTC(2026, 11, 1) / 1000,
        },
      ],
    },
    ...rest,
  } as unknown as Stripe.Subscription;
}

describe('PersonalBillingService', () => {
  let store: FakePersonalBillingStore;
  let service: PersonalBillingService;
  let stripe: {
    customers: { create: jest.Mock };
    checkout: { sessions: { create: jest.Mock; list: jest.Mock; expire: jest.Mock } };
    subscriptions: { retrieve: jest.Mock };
    billingPortal: { sessions: { create: jest.Mock } };
  };

  beforeEach(() => {
    store = new FakePersonalBillingStore();
    const config = { get: (key: string) => PRICES[key] ?? (key === 'ENTITLEMENT_CACHE_TTL_MS' ? 30_000 : undefined) };
    service = new PersonalBillingService(
      config as never,
      store as unknown as PersonalBillingStore,
      new EntitlementCacheService(config as never),
    );
    stripe = {
      customers: { create: jest.fn().mockResolvedValue({ id: 'cus_new' }) },
      checkout: {
        sessions: {
          create: jest.fn().mockResolvedValue({ url: 'https://checkout.stripe.test/s' }),
          list: jest.fn().mockResolvedValue({ data: [] }),
          expire: jest.fn(),
        },
      },
      subscriptions: { retrieve: jest.fn() },
      billingPortal: { sessions: { create: jest.fn().mockResolvedValue({ url: 'https://portal.test' }) } },
    };
    (service as unknown as { stripe: unknown }).stripe = stripe;
  });

  function lastCheckoutParams(): Stripe.Checkout.SessionCreateParams {
    return stripe.checkout.sessions.create.mock.calls.at(-1)[0];
  }

  describe('checkout and the $2 trial', () => {
    it('adds a 7-day trial and the $2 fee on Pro', async () => {
      await service.createCheckoutSession(USER, { targetTier: 'pro', trial: true });
      const params = lastCheckoutParams();
      expect(params.mode).toBe('subscription');
      expect(params.line_items).toEqual([
        { price: 'price_pro', quantity: 1 },
        { price: 'price_trial_fee', quantity: 1 },
      ]);
      expect(params.subscription_data).toMatchObject({
        trial_period_days: 7,
        metadata: { user_id: 'user_1', targetTier: 'pro', trial: '1' },
      });
    });

    it('rejects retired or non-self-serve tiers at checkout', async () => {
      await expect(
        service.createCheckoutSession(USER, { targetTier: 'lite' as never }),
      ).rejects.toThrow();
      await expect(
        service.createCheckoutSession(USER, { targetTier: 'ultra' as never }),
      ).rejects.toThrow();
      await expect(
        service.createCheckoutSession(USER, { targetTier: 'enterprise' as never }),
      ).rejects.toThrow();
    });

    it('gives the trial only once per user', async () => {
      await store.upsertBilling('user_1', {
        stripeCustomerId: 'cus_1',
        trialUsedAt: new Date('2026-06-01T00:00:00.000Z'),
      });
      await service.createCheckoutSession(USER, { targetTier: 'pro', trial: true });
      const params = lastCheckoutParams();
      expect(params.line_items).toEqual([{ price: 'price_pro', quantity: 1 }]);
      expect(params.subscription_data?.trial_period_days).toBeUndefined();
      expect(params.customer).toBe('cus_1');
    });

    it('creates one Stripe customer per user, tagged with the user id', async () => {
      await service.createCheckoutSession(USER, { targetTier: 'pro' });
      expect(stripe.customers.create).toHaveBeenCalledWith(
        { email: 'person@example.com', name: 'Person', metadata: { user_id: 'user_1' } },
        { idempotencyKey: 'personal-customer-user_1' },
      );
      expect((await store.getBilling('user_1'))?.stripeCustomerId).toBe('cus_new');
      expect(lastCheckoutParams().line_items).toEqual([{ price: 'price_pro', quantity: 1 }]);
    });

    it('sends subscribers to the portal instead', async () => {
      await store.upsertBilling('user_1', {
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: 'sub_1',
        status: 'active',
        currentTier: 'pro',
      });
      await expect(
        service.createCheckoutSession(USER, { targetTier: 'pro' }),
      ).rejects.toBeInstanceOf(ForbiddenException);
    });
  });

  describe('Obvee credits', () => {
    it('sells packs in payment mode with the purchase in metadata', async () => {
      await store.upsertBilling('user_1', {
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: 'sub_1',
        status: 'active',
        currentTier: 'pro',
      });
      await service.createCreditsCheckoutSession(USER, { packs: 3 });
      expect(lastCheckoutParams()).toMatchObject({
        mode: 'payment',
        customer: 'cus_1',
        line_items: [{ price: 'price_credits', quantity: 3 }],
        metadata: { kind: 'obvee_credits', user_id: 'user_1', packs: '3' },
      });
    });

    it('needs the Pro plan', async () => {
      await expect(service.createCreditsCheckoutSession(USER, { packs: 1 })).rejects.toMatchObject({
        status: 403,
        response: { code: 'PLAN_REQUIRED_PRO' },
      });
      await expect(
        service.createCreditsCheckoutSession(USER, { packs: 1 }),
      ).rejects.toBeInstanceOf(HttpException);
    });

    it('grants credits once per Checkout Session', async () => {
      const session = {
        id: 'cs_1',
        mode: 'payment',
        payment_status: 'paid',
        metadata: { kind: 'obvee_credits', user_id: 'user_1', packs: '2' },
      } as unknown as Stripe.Checkout.Session;

      expect(await service.handleCheckoutCompleted(session)).toBe(true);
      expect(await service.handleCheckoutCompleted(session)).toBe(true);
      expect(await store.getCreditSeconds('user_1')).toBe(1_200);
      expect(store.ledger).toHaveLength(1);
    });

    it('waits for payment before granting', async () => {
      const session = {
        id: 'cs_2',
        mode: 'payment',
        payment_status: 'unpaid',
        metadata: { kind: 'obvee_credits', user_id: 'user_1', packs: '1' },
      } as unknown as Stripe.Checkout.Session;
      await service.handleCheckoutCompleted(session);
      expect(await store.getCreditSeconds('user_1')).toBe(0);
    });
  });

  describe('webhooks: price -> tier', () => {
    it.each([
      ['price_lite', null],
      ['price_pro', 'pro'],
      ['price_ultra', 'pro'],
      ['price_legacy_teams', 'pro'],
      ['price_legacy_business', 'pro'],
      ['price_unknown', null],
    ])('%s -> %s', (priceId, tier) => {
      expect(service.tierForPriceId(priceId)).toBe(tier);
    });

    it('writes the subscription onto the user, marks the trial used, and clears liteMigratedAt', async () => {
      await store.upsertBilling('user_1', {
        currentTier: 'free',
        liteMigratedAt: new Date('2026-10-15T00:00:00.000Z'),
      });
      const trialStart = Date.UTC(2026, 10, 1) / 1000;
      const sub = subscription({
        priceId: 'price_pro',
        status: 'trialing',
        trial_start: trialStart,
        trial_end: trialStart + 7 * 24 * 60 * 60,
        metadata: { user_id: 'user_1' },
      });
      await service.syncSubscription(sub);
      expect(await store.getBilling('user_1')).toMatchObject({
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: 'sub_1',
        status: 'trialing',
        currentTier: 'pro',
        stripePriceId: 'price_pro',
        currentPeriodEnd: new Date(Date.UTC(2026, 11, 1)),
        trialUsedAt: new Date(trialStart * 1000),
        liteMigratedAt: null,
      });
    });

    it('keeps legacy Ultra subscriptions on Pro until migrated at renewal', async () => {
      stripe.subscriptions.retrieve.mockResolvedValue(subscription({ priceId: 'price_ultra' }));
      const handled = await service.handleCheckoutCompleted({
        id: 'cs_sub',
        mode: 'subscription',
        subscription: 'sub_1',
        metadata: { user_id: 'user_1', billingModel: 'personal_v2' },
      } as unknown as Stripe.Checkout.Session);
      expect(handled).toBe(true);
      expect((await store.getBilling('user_1'))?.currentTier).toBe('pro');
    });

    it('leaves organization checkouts to organization billing', async () => {
      const handled = await service.handleCheckoutCompleted({
        id: 'cs_org',
        mode: 'subscription',
        subscription: 'sub_org',
        metadata: { organizationId: 'org_1' },
      } as unknown as Stripe.Checkout.Session);
      expect(handled).toBe(false);
    });

    it('drops a canceled subscription to free and keeps past due on the tier', async () => {
      await service.syncSubscription(subscription({ status: 'past_due', metadata: { user_id: 'user_1' } }));
      expect(await store.getBilling('user_1')).toMatchObject({ status: 'past_due', currentTier: 'pro' });

      await service.syncSubscription(subscription({ status: 'canceled', metadata: { user_id: 'user_1' } }));
      expect(await store.getBilling('user_1')).toMatchObject({
        status: 'canceled',
        currentTier: 'free',
        stripeSubscriptionId: null,
      });
    });

    it('preserves liteMigratedAt when a canceled Lite subscription webhook arrives', async () => {
      const migratedAt = new Date('2026-10-15T00:00:00.000Z');
      await store.upsertBilling('user_1', {
        stripeSubscriptionId: 'sub_lite',
        status: 'canceled',
        currentTier: 'free',
        liteMigratedAt: migratedAt,
      });
      await service.syncSubscription(
        subscription({
          id: 'sub_lite',
          priceId: 'price_lite',
          status: 'canceled',
          metadata: { user_id: 'user_1' },
        }),
      );
      expect(await store.getBilling('user_1')).toMatchObject({
        currentTier: 'free',
        liteMigratedAt: migratedAt,
      });
    });

    it('preserves liteMigratedAt when a failed/incomplete subscription webhook arrives', async () => {
      const migratedAt = new Date('2026-10-15T00:00:00.000Z');
      await store.upsertBilling('user_1', {
        currentTier: 'free',
        liteMigratedAt: migratedAt,
      });
      await service.syncSubscription(
        subscription({
          id: 'sub_inc',
          priceId: 'price_pro',
          status: 'incomplete',
          metadata: { user_id: 'user_1' },
        }),
      );
      expect(await store.getBilling('user_1')).toMatchObject({
        status: 'incomplete',
        liteMigratedAt: migratedAt,
      });
    });

    it('keeps pendingTier/pendingEffectiveAt while subscription is still on legacy Ultra price, and clears once switched to Pro price', async () => {
      const renewal = new Date('2026-12-01T00:00:00.000Z');
      await store.upsertBilling('user_1', {
        stripeSubscriptionId: 'sub_1',
        status: 'active',
        currentTier: 'pro',
        pendingTier: 'pro',
        pendingEffectiveAt: renewal,
      });

      // Metadata update webhook before renewal (item still on price_ultra): keep pending info.
      await service.syncSubscription(
        subscription({
          id: 'sub_1',
          priceId: 'price_ultra',
          status: 'active',
          metadata: { user_id: 'user_1', targetTier: 'pro' },
        }),
      );
      expect(await store.getBilling('user_1')).toMatchObject({
        currentTier: 'pro',
        pendingTier: 'pro',
        pendingEffectiveAt: renewal,
      });

      // Renewal webhook after schedule switches item to price_pro: clear pending info.
      await service.syncSubscription(
        subscription({
          id: 'sub_1',
          priceId: 'price_pro',
          status: 'active',
          metadata: { user_id: 'user_1', targetTier: 'pro' },
        }),
      );
      expect(await store.getBilling('user_1')).toMatchObject({
        currentTier: 'pro',
        pendingTier: null,
        pendingEffectiveAt: null,
      });
    });

    it('ignores the end of a superseded subscription', async () => {
      await store.upsertBilling('user_1', {
        stripeSubscriptionId: 'sub_new',
        status: 'active',
        currentTier: 'pro',
      });
      await service.syncSubscription(
        subscription({ id: 'sub_old', status: 'canceled', metadata: { user_id: 'user_1' } }),
      );
      expect(await store.getBilling('user_1')).toMatchObject({
        stripeSubscriptionId: 'sub_new',
        currentTier: 'pro',
      });
    });

    it('recognises personal subscriptions by metadata, price (including legacy Lite/Ultra) or stored id', async () => {
      expect(await service.isPersonalSubscription(subscription({ metadata: { user_id: 'u' } }))).toBe(true);
      expect(await service.isPersonalSubscription(subscription({ priceId: 'price_pro' }))).toBe(true);
      expect(await service.isPersonalSubscription(subscription({ priceId: 'price_lite' }))).toBe(true);
      expect(await service.isPersonalSubscription(subscription({ priceId: 'price_ultra' }))).toBe(true);
      expect(
        await service.isPersonalSubscription(subscription({ priceId: 'price_legacy_teams' })),
      ).toBe(false);
    });
  });

  describe('portal', () => {
    it('switches plans to Pro at quantity 1', async () => {
      await store.upsertBilling('user_1', {
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: 'sub_1',
        status: 'active',
        currentTier: 'pro',
      });
      stripe.subscriptions.retrieve.mockResolvedValue(subscription({ priceId: 'price_ultra' }));
      await service.createPortalSession(USER, { targetTier: 'pro', returnUrl: 'https://app.test/x' });
      expect(stripe.billingPortal.sessions.create).toHaveBeenCalledWith(
        expect.objectContaining({
          customer: 'cus_1',
          flow_data: expect.objectContaining({
            type: 'subscription_update_confirm',
            subscription_update_confirm: {
              subscription: 'sub_1',
              items: [{ id: 'si_1', price: 'price_pro', quantity: 1 }],
            },
          }),
        }),
      );
    });

    it('only returns people to Collabute after the portal', async () => {
      await store.upsertBilling('user_1', {
        stripeCustomerId: 'cus_1',
        stripeSubscriptionId: 'sub_1',
        status: 'active',
        currentTier: 'pro',
      });
      stripe.subscriptions.retrieve.mockResolvedValue(subscription({ priceId: 'price_pro' }));
      const returnUrls = async (returnUrl: string) => {
        stripe.billingPortal.sessions.create.mockClear();
        await service.createPortalSession(USER, { returnUrl });
        return (stripe.billingPortal.sessions.create.mock.calls[0][0] as { return_url: string }).return_url;
      };
      expect(await returnUrls('https://evil.example/phish')).toBe('collabute://billing/return');
      expect(await returnUrls('http://collabute.ai/x')).toBe('collabute://billing/return');
      expect(await returnUrls('https://collabute.ai.evil.example/x')).toBe('collabute://billing/return');
      expect(await returnUrls('https://collabute.ai/pricing')).toBe('https://collabute.ai/pricing');
      expect(await returnUrls('collabute://billing/return')).toBe('collabute://billing/return');
    });
  });
});
