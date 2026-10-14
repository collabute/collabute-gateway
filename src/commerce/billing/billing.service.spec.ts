import { Test, TestingModule } from '@nestjs/testing';
import type Stripe from 'stripe';
import { BillingService, calculateReservedTeamCounts } from './billing.service';
import { EntitlementCacheService } from './entitlement-cache.service';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import { EmailService } from '@/core/email/email.service';

jest.mock('@workos-inc/node', () => ({
  WorkOS: jest.fn().mockImplementation(() => ({})),
}));

const subscriptionsRetrieve = jest.fn();
const subscriptionsUpdate = jest.fn();
const subscriptionsList = jest.fn();
const checkoutSessionsCreate = jest.fn();
const checkoutSessionsList = jest.fn();
const checkoutSessionsExpire = jest.fn();
const customersRetrieve = jest.fn();
const customersSearch = jest.fn();
const portalSessionsCreate = jest.fn();
jest.mock('stripe', () =>
  jest.fn().mockImplementation(() => ({
    subscriptions: {
      retrieve: subscriptionsRetrieve,
      update: subscriptionsUpdate,
      list: subscriptionsList,
    },
    customers: {
      retrieve: customersRetrieve,
      search: customersSearch,
    },
    checkout: {
      sessions: {
        create: checkoutSessionsCreate,
        list: checkoutSessionsList,
        expire: checkoutSessionsExpire,
      },
    },
    billingPortal: {
      sessions: { create: portalSessionsCreate },
    },
  })),
);

describe('calculateReservedTeamCounts', () => {
  it('does not reserve seats twice for accepted members with stale pending invites', () => {
    const counts = calculateReservedTeamCounts(
      [
        { userId: 'user_1', email: 'one@openforest.co' },
        { userId: 'user_2', email: 'two@openforest.co' },
        { userId: 'user_3', email: 'three@openforest.co' },
        // Defensive duplicate membership data must still represent one seat.
        { userId: 'user_3', email: 'three@openforest.co' },
      ],
      [
        // These stale rows represent people who are already members.
        { email: 'ONE@OPENFOREST.CO' },
        { email: 'two@openforest.co' },
        // Duplicate pending rows for one genuinely invited person reserve one seat.
        { email: 'future@openforest.co' },
        { email: 'FUTURE@OPENFOREST.CO' },
      ],
    );

    expect(counts).toEqual({
      acceptedMemberCount: 3,
      pendingInviteCount: 1,
      billingTeamSize: 4,
    });
  });
});

/** Resolves once all currently-queued microtasks have run. */
const flushMicrotasks = () => new Promise<void>((resolve) => setImmediate(resolve));

describe('BillingService — Stripe off the request path', () => {
  let service: BillingService;

  const paidButFreeRow = {
    organizationId: 'org-stale',
    stripeCustomerId: 'cus_1',
    stripeSubscriptionId: 'sub_1',
    status: 'active',
    currentTier: 'free',
    billingInterval: 'monthly',
    currentPeriodEnd: null,
    pendingTier: null,
    pendingInterval: null,
    pendingEffectiveAt: null,
  };

  const selectResult: { rows: unknown[] } = { rows: [] };

  const drizzleServiceMock = {
    db: {
      select: jest.fn(() => ({
        from: jest.fn(() => {
          const resolved = Promise.resolve(selectResult.rows);
          return {
            where: jest.fn(() => Object.assign(resolved, { limit: jest.fn(() => resolved) })),
          };
        }),
      })),
      insert: jest.fn(() => ({
        values: jest.fn(() => ({
          onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
        })),
      })),
      update: jest.fn(() => ({
        set: jest.fn(() => ({
          where: jest.fn().mockResolvedValue(undefined),
        })),
      })),
    },
  };

  const configServiceMock = {
    get: jest.fn((key: string) => {
      if (key === 'STRIPE_SECRET_KEY') return 'sk_test_123';
      if (key === 'WORKOS_API_KEY') return 'wk_test_123';
      if (key === 'STRIPE_PRO_MONTHLY_PRICE_ID') return 'price_pro_monthly';
      if (key === 'STRIPE_PRO_ANNUAL_PRICE_ID') return 'price_pro_annual';
      if (key === 'STRIPE_BUSINESS_MONTHLY_PRICE_ID') return 'price_business_monthly';
      if (key === 'STRIPE_BUSINESS_ANNUAL_PRICE_ID') return 'price_business_annual';
      return undefined;
    }),
  };

  const entitlementCacheMock = {
    invalidate: jest.fn(),
    getOrCompute: jest.fn(),
    clear: jest.fn(),
  };

  const emailServiceMock = {
    sendTransactional: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    selectResult.rows = [paidButFreeRow];
    emailServiceMock.sendTransactional.mockResolvedValue(undefined);
    checkoutSessionsCreate.mockResolvedValue({ url: 'https://checkout.stripe.test/session' });
    checkoutSessionsList.mockResolvedValue({ data: [] });
    checkoutSessionsExpire.mockResolvedValue({});

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BillingService,
        { provide: DrizzleService, useValue: drizzleServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
        { provide: EntitlementCacheService, useValue: entitlementCacheMock },
        { provide: EmailService, useValue: emailServiceMock },
      ],
    }).compile();

    service = module.get<BillingService>(BillingService);
  });

  it('getStatus resolves without awaiting Stripe on a paid-but-free row', async () => {
    // Never-resolving Stripe call: getStatus must not depend on it.
    subscriptionsRetrieve.mockReturnValue(new Promise(() => {}));

    const status = await service.getStatus('org-stale');

    expect(status).toBeDefined();
    expect(status.currentTier).toBe('free');
  });

  it('schedules exactly one background reconcile for concurrent requests', async () => {
    subscriptionsRetrieve.mockReturnValue(new Promise(() => {}));

    await service.getStatus('org-stale');
    await service.getStatus('org-stale');

    expect(subscriptionsRetrieve).toHaveBeenCalledTimes(1);
  });

  it('clears the row to canceled/free when Stripe reports the subscription missing', async () => {
    subscriptionsRetrieve.mockRejectedValue({
      code: 'resource_missing',
      param: 'id',
      message: 'No such subscription: sub_1',
    });

    await service.getStatus('org-stale');
    await flushMicrotasks();

    // The clear goes through upsertOrganizationBillingRecord → insert +
    // entitlement cache invalidation.
    expect(drizzleServiceMock.db.insert).toHaveBeenCalled();
    expect(entitlementCacheMock.invalidate).toHaveBeenCalledWith('org-stale');
  });

  it('does not call Stripe at all for consistent billing rows', async () => {
    selectResult.rows = [
      { ...paidButFreeRow, organizationId: 'org-ok', currentTier: 'small_teams' },
    ];

    await service.getStatus('org-ok');

    expect(subscriptionsRetrieve).not.toHaveBeenCalled();
  });

  it('opens the billing portal for the migrated customer when stored Stripe ids are gone', async () => {
    selectResult.rows = [
      {
        ...paidButFreeRow,
        organizationId: 'org_01M1KNPS5VQJP412046JC70BGC',
        stripeCustomerId: 'cus_old',
        stripeSubscriptionId: 'sub_old',
        status: 'trialing',
        currentTier: 'small_teams',
      },
    ];
    customersRetrieve.mockRejectedValue({
      code: 'resource_missing',
      message: "No such customer: 'cus_old'",
    });
    customersSearch.mockResolvedValue({ data: [{ id: 'cus_new' }] });
    subscriptionsRetrieve.mockRejectedValue({
      code: 'resource_missing',
      param: 'id',
      message: "No such subscription: 'sub_old'",
    });
    subscriptionsList.mockResolvedValue({ data: [] });
    portalSessionsCreate.mockResolvedValue({
      url: 'https://billing.stripe.com/p/session_123',
    });

    const result = await service.createPortalSession('org_01M1KNPS5VQJP412046JC70BGC', {
      returnUrl: 'collabute://billing/success',
      billingInterval: 'monthly',
    });

    expect(result).toEqual({ url: 'https://billing.stripe.com/p/session_123' });
    expect(portalSessionsCreate).toHaveBeenCalledWith({
      customer: 'cus_new',
      return_url: 'https://collabute.ai/app/settings?tab=billing',
    });
    expect(drizzleServiceMock.db.update).toHaveBeenCalled();
  });

  it('returns an active billing row when the auxiliary team-count lookup fails', async () => {
    selectResult.rows = [
      { ...paidButFreeRow, organizationId: 'org-paid', currentTier: 'small_teams' },
    ];
    jest
      .spyOn(service, 'getReservedTeamCounts')
      .mockRejectedValue(new Error('invitation count query timed out'));

    await expect(service.getStatus('org-paid')).resolves.toMatchObject({
      subscribed: true,
      status: 'active',
      currentTier: 'small_teams',
    });
  });

  it('reconcileAllStaleRows schedules reconciles only for inconsistent rows', async () => {
    subscriptionsRetrieve.mockReturnValue(new Promise(() => {}));
    selectResult.rows = [
      paidButFreeRow,
      { ...paidButFreeRow, organizationId: 'org-ok', currentTier: 'small_teams' },
    ];

    await service.reconcileAllStaleRows();

    expect(subscriptionsRetrieve).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['small_teams', 3, 3],
    ['big_teams', 2, 5],
  ] as const)(
    'creates %s checkout with the correct seat quantity and trial',
    async (targetTier, reservedSeats, expectedQuantity) => {
      selectResult.rows = [
        {
          ...paidButFreeRow,
          stripeSubscriptionId: null,
          status: 'canceled',
        },
      ];
      jest.spyOn(service, 'getReservedTeamCounts').mockResolvedValue({
        acceptedMemberCount: reservedSeats,
        pendingInviteCount: 0,
        billingTeamSize: reservedSeats,
      });

      await service.createCheckoutSession(
        'org-checkout',
        'owner@collabute.com',
        'Collabute',
        { targetTier, billingInterval: 'monthly' },
        'user_1',
      );

      expect(checkoutSessionsCreate).toHaveBeenCalledWith(
        expect.objectContaining({
          managed_payments: { enabled: true },
          line_items: [
            expect.objectContaining({ quantity: expectedQuantity }),
          ],
          subscription_data: expect.objectContaining({
            trial_period_days: 14,
          }),
          metadata: expect.objectContaining({
            dubCustomerExternalId: 'user_1',
          }),
        }),
      );
    },
  );

  it('applies a claimed startup grant without a trial or a card, and frees abandoned checkouts', async () => {
    selectResult.rows = [
      {
        ...paidButFreeRow,
        stripeSubscriptionId: null,
        status: 'canceled',
      },
    ];
    jest.spyOn(service, 'getReservedTeamCounts').mockResolvedValue({
      acceptedMemberCount: 1,
      pendingInviteCount: 0,
      billingTeamSize: 1,
    });
    jest
      .spyOn(
        service as unknown as { findStartupGrantPromotionCodeId: (id: string) => Promise<string | null> },
        'findStartupGrantPromotionCodeId',
      )
      .mockResolvedValue('promo_grant');
    checkoutSessionsList.mockResolvedValue({ data: [{ id: 'cs_abandoned' }] });

    await service.createCheckoutSession(
      'org-checkout',
      'owner@collabute.com',
      'Collabute',
      { targetTier: 'small_teams', billingInterval: 'monthly' },
      'user_1',
    );

    expect(checkoutSessionsList).toHaveBeenCalledWith(
      expect.objectContaining({ customer: 'cus_1', status: 'open' }),
    );
    expect(checkoutSessionsExpire).toHaveBeenCalledWith('cs_abandoned');
    expect(checkoutSessionsExpire.mock.invocationCallOrder[0]).toBeLessThan(
      checkoutSessionsCreate.mock.invocationCallOrder[0],
    );
    const params = checkoutSessionsCreate.mock.calls[0][0];
    expect(params).toEqual(
      expect.objectContaining({
        discounts: [{ promotion_code: 'promo_grant' }],
        payment_method_collection: 'if_required',
      }),
    );
    expect(params).not.toHaveProperty('allow_promotion_codes');
    expect(params.subscription_data).not.toHaveProperty('trial_period_days');
  });

  it('synchronizes recognized per-seat subscription quantities', async () => {
    selectResult.rows = [
      {
        ...paidButFreeRow,
        currentTier: 'small_teams',
        stripePriceId: 'price_pro_monthly',
        seatQuantity: 2,
      },
    ];
    const subscription = {
      id: 'sub_1',
      customer: 'cus_1',
      status: 'active',
      metadata: {
        organizationId: 'org-stale',
        targetTier: 'small_teams',
        billingInterval: 'monthly',
      },
      items: {
        data: [
          {
            id: 'si_1',
            quantity: 2,
            price: {
              id: 'price_pro_monthly',
              recurring: { interval: 'month', interval_count: 1 },
            },
          },
        ],
      },
    } as unknown as Stripe.Subscription;
    subscriptionsRetrieve.mockResolvedValue(subscription);
    subscriptionsUpdate.mockResolvedValue({
      ...subscription,
      items: {
        data: [{ ...subscription.items.data[0], quantity: 3 }],
      },
    });
    jest.spyOn(service, 'getReservedTeamCounts').mockResolvedValue({
      acceptedMemberCount: 3,
      pendingInviteCount: 0,
      billingTeamSize: 3,
    });

    await service.syncSubscriptionSeatQuantity('org-stale');

    expect(subscriptionsUpdate).toHaveBeenCalledWith('sub_1', {
      items: [{ id: 'si_1', quantity: 3 }],
      proration_behavior: 'create_prorations',
    });
  });

  it('does not change legacy flat-price subscription quantities', async () => {
    selectResult.rows = [
      {
        ...paidButFreeRow,
        currentTier: 'small_teams',
        stripePriceId: 'price_legacy_flat',
        seatQuantity: 1,
      },
    ];

    await service.syncSubscriptionSeatQuantity('org-stale');

    expect(subscriptionsRetrieve).not.toHaveBeenCalled();
    expect(subscriptionsUpdate).not.toHaveBeenCalled();
  });
});

describe('BillingService — subscription lifecycle emails', () => {
  let service: BillingService;

  // Minimal chainable query-builder mocks (mirrors team.service.spec.ts):
  // each helper builds a *fresh* object so a test can queue up distinct
  // results (via selectMock.mockReturnValueOnce) for each select() call the
  // service makes, in call order.
  function selectWithLimit(rows: unknown[]) {
    const builder: Record<string, jest.Mock> = {};
    builder.from = jest.fn(() => builder);
    builder.innerJoin = jest.fn(() => builder);
    builder.where = jest.fn(() => builder);
    builder.limit = jest.fn(() => Promise.resolve(rows));
    return builder;
  }

  function selectWithoutLimit(rows: unknown[]) {
    const builder: Record<string, jest.Mock> = {};
    builder.from = jest.fn(() => builder);
    builder.innerJoin = jest.fn(() => builder);
    builder.where = jest.fn(() => Promise.resolve(rows));
    return builder;
  }

  /** Same shape as `selectWithLimit`, but the terminal call rejects -- used
   * to simulate a DB error inside the owner lookup (`findOrganizationOwner`). */
  function selectWithLimitRejecting(error: Error) {
    const builder: Record<string, jest.Mock> = {};
    builder.from = jest.fn(() => builder);
    builder.innerJoin = jest.fn(() => builder);
    builder.where = jest.fn(() => builder);
    builder.limit = jest.fn(() => Promise.reject(error));
    return builder;
  }

  const selectMock = jest.fn();
  const insertValuesMock = jest.fn(() => ({
    onConflictDoUpdate: jest.fn().mockResolvedValue(undefined),
  }));
  const insertMock = jest.fn(() => ({ values: insertValuesMock }));

  const drizzleServiceMock = {
    db: {
      select: selectMock,
      insert: insertMock,
    },
  };

  const configServiceMock = {
    get: jest.fn((key: string) => {
      if (key === 'STRIPE_SECRET_KEY') return 'sk_test_123';
      if (key === 'WORKOS_API_KEY') return 'wk_test_123';
      return undefined;
    }),
  };

  const entitlementCacheMock = {
    invalidate: jest.fn(),
    getOrCompute: jest.fn(),
    clear: jest.fn(),
  };

  const emailServiceMock = {
    sendTransactional: jest.fn().mockResolvedValue(undefined),
  };

  const ownerRow = { userId: 'owner-user' };

  beforeEach(async () => {
    jest.clearAllMocks();
    emailServiceMock.sendTransactional.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BillingService,
        { provide: DrizzleService, useValue: drizzleServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
        { provide: EntitlementCacheService, useValue: entitlementCacheMock },
        { provide: EmailService, useValue: emailServiceMock },
      ],
    }).compile();

    service = module.get<BillingService>(BillingService);
  });

  describe('findOrganizationOwner', () => {
    it('queries member joined to user, filtered on organizationId + role = owner', async () => {
      selectMock.mockReturnValueOnce(selectWithLimit([ownerRow]));

      const owner = await (
        service as unknown as { findOrganizationOwner(id: string): Promise<{ userId: string } | null> }
      ).findOrganizationOwner('org_1');

      expect(owner).toEqual({ userId: 'owner-user' });
      expect(selectMock).toHaveBeenCalledTimes(1);
    });

    it('returns null (not throwing) when no owner row exists', async () => {
      selectMock.mockReturnValueOnce(selectWithLimit([]));

      const owner = await (
        service as unknown as { findOrganizationOwner(id: string): Promise<{ userId: string } | null> }
      ).findOrganizationOwner('org_1');

      expect(owner).toBeNull();
    });
  });

  /**
   * A subscription with metadata.organizationId + metadata.targetTier/
   * billingInterval set, and status 'active', takes the shortest path
   * through syncBillingFromSubscriptionEvent: resolveOrganizationId short-
   * circuits on metadataOrganizationId (no DB call), and
   * leaves exactly 4 select() calls before the owner lookup:
   *   1. getBillingRow (existingBilling)            -> selectWithLimit([])
   *   2. getReservedTeamCounts: member count         -> selectWithoutLimit
   *   3. getReservedTeamCounts: invitation count      -> selectWithoutLimit
   *   4. getBillingRow (scheduled seat sync)          -> selectWithLimit([]) -> null -> early return
   *   5. findOrganizationOwner (member/user join)     -> selectWithLimit([ownerRow])
   */
  function queueSyncBillingSelects() {
    selectMock
      .mockReturnValueOnce(selectWithLimit([]))
      .mockReturnValueOnce(selectWithoutLimit([]))
      .mockReturnValueOnce(selectWithoutLimit([]))
      .mockReturnValueOnce(selectWithLimit([]))
      .mockReturnValueOnce(selectWithLimit([ownerRow]));
  }

  function buildSubscription(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      id: 'sub_1',
      status: 'active',
      customer: 'cus_1',
      items: { data: [] },
      metadata: {
        organizationId: 'org_1',
        targetTier: 'small_teams',
        billingInterval: 'monthly',
      },
      ...overrides,
    } as unknown as Stripe.Subscription;
  }

  describe('handleCheckoutCompleted', () => {
    it('sends a SUBSCRIPTION_CHANGED email keyed by subscription id (not session id) with an activated suffix', async () => {
      const subscription = buildSubscription({ id: 'sub_checkout' });
      subscriptionsRetrieve.mockResolvedValueOnce(subscription);
      queueSyncBillingSelects();

      const session = {
        id: 'cs_123',
        metadata: { organizationId: 'org_1' },
        subscription: 'sub_checkout',
        customer: 'cus_1',
      } as unknown as Stripe.Checkout.Session;

      await service.handleCheckoutCompleted(session);

      expect(emailServiceMock.sendTransactional).toHaveBeenCalledTimes(1);
      const call = emailServiceMock.sendTransactional.mock.calls[0][0];
      expect(call.userId).toBe('owner-user');
      expect(call.organizationId).toBe('org_1');
      expect(call.transactionalKind).toBe('SUBSCRIPTION_CHANGED');
      expect(call.dedupeKey).toBe('transactional:subscription-changed:sub_checkout:activated');
      expect(call.title).toContain('subscription is now active');
    });

    it('dedupes against customer.subscription.created for the same purchase (identical key)', async () => {
      const subscription = buildSubscription({ id: 'sub_checkout' });
      subscriptionsRetrieve.mockResolvedValueOnce(subscription);
      queueSyncBillingSelects();

      const session = {
        id: 'cs_123',
        metadata: { organizationId: 'org_1' },
        subscription: 'sub_checkout',
        customer: 'cus_1',
      } as unknown as Stripe.Checkout.Session;

      await service.handleCheckoutCompleted(session);
      const checkoutKey = emailServiceMock.sendTransactional.mock.calls[0][0].dedupeKey;

      emailServiceMock.sendTransactional.mockClear();
      queueSyncBillingSelects();
      await service.handleSubscriptionCreated(buildSubscription({ id: 'sub_checkout' }));
      const createdKey = emailServiceMock.sendTransactional.mock.calls[0][0].dedupeKey;

      expect(createdKey).toBe(checkoutKey);
    });

    it('does not send an email when the org has no owner', async () => {
      const subscription = buildSubscription({ id: 'sub_checkout' });
      subscriptionsRetrieve.mockResolvedValueOnce(subscription);
      selectMock
        .mockReturnValueOnce(selectWithLimit([]))
        .mockReturnValueOnce(selectWithoutLimit([]))
        .mockReturnValueOnce(selectWithoutLimit([]))
        .mockReturnValueOnce(selectWithLimit([]))
        .mockReturnValueOnce(selectWithLimit([])); // no owner row

      const session = {
        id: 'cs_123',
        metadata: { organizationId: 'org_1' },
        subscription: 'sub_checkout',
        customer: 'cus_1',
      } as unknown as Stripe.Checkout.Session;

      await expect(service.handleCheckoutCompleted(session)).resolves.toBeUndefined();
      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
    });
  });

  describe('handleSubscriptionCreated', () => {
    it('sends a SUBSCRIPTION_CHANGED email keyed by subscription id with an activated suffix', async () => {
      const subscription = buildSubscription({ id: 'sub_new' });
      queueSyncBillingSelects();

      await service.handleSubscriptionCreated(subscription);

      expect(emailServiceMock.sendTransactional).toHaveBeenCalledTimes(1);
      const call = emailServiceMock.sendTransactional.mock.calls[0][0];
      expect(call.userId).toBe('owner-user');
      expect(call.dedupeKey).toBe('transactional:subscription-changed:sub_new:activated');
      expect(call.title).toBe('Your subscription is now active');
    });

    /**
     * Covers syncBillingFromSubscriptionEvent's null-return branch: when
     * resolveOrganizationId exhausts metadata.organizationId (absent), the
     * by-subscription-id billing row (no match), and the by-customer-id
     * billing row (no match — the WorkOS fallback also can't resolve it,
     * since the mocked WorkOS client has no `organizations` API and its
     * lookup is swallowed by resolveOrganizationId's own try/catch), the
     * handler must skip the SUBSCRIPTION_CHANGED email entirely. The billing
     * sync itself already gave up before this point (syncBillingFromSubscriptionEvent
     * returns null right after resolveOrganizationId fails), so there's
     * nothing else to assert here.
     */
    it('does not send a SUBSCRIPTION_CHANGED email when no organization can be resolved for the subscription', async () => {
      const subscription = buildSubscription({
        id: 'sub_orphan',
        customer: 'cus_orphan',
        metadata: { targetTier: 'small_teams', billingInterval: 'monthly' }, // no organizationId
      });

      selectMock
        .mockReturnValueOnce(selectWithLimit([])) // getBillingBySubscriptionId: no match
        .mockReturnValueOnce(selectWithLimit([])); // getBillingByCustomerId: no match

      await expect(service.handleSubscriptionCreated(subscription)).resolves.toBeUndefined();

      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
    });
  });

  describe('handleSubscriptionUpdated', () => {
    it('sends a SUBSCRIPTION_CHANGED email keyed by subscription id + resulting status/plan', async () => {
      const subscription = buildSubscription({ id: 'sub_upd' });
      queueSyncBillingSelects();

      await service.handleSubscriptionUpdated(subscription);

      expect(emailServiceMock.sendTransactional).toHaveBeenCalledTimes(1);
      const call = emailServiceMock.sendTransactional.mock.calls[0][0];
      expect(call.userId).toBe('owner-user');
      expect(call.dedupeKey).toBe(
        'transactional:subscription-changed:sub_upd:updated:active:small_teams:monthly',
      );
      expect(call.title).toContain('updated');
    });

    it('gives two genuinely different plan changes on the same subscription distinct dedupe keys', async () => {
      queueSyncBillingSelects();
      await service.handleSubscriptionUpdated(
        buildSubscription({
          id: 'sub_plan_change',
          metadata: { organizationId: 'org_1', targetTier: 'small_teams', billingInterval: 'monthly' },
        }),
      );

      queueSyncBillingSelects();
      await service.handleSubscriptionUpdated(
        buildSubscription({
          id: 'sub_plan_change',
          metadata: { organizationId: 'org_1', targetTier: 'big_teams', billingInterval: 'annual' },
        }),
      );

      const dedupeKeys = emailServiceMock.sendTransactional.mock.calls.map((call) => call[0].dedupeKey);
      expect(dedupeKeys[0]).not.toBe(dedupeKeys[1]);
    });

    it('gives a redelivered event (same resulting status/plan) an identical dedupe key', async () => {
      queueSyncBillingSelects();
      await service.handleSubscriptionUpdated(buildSubscription({ id: 'sub_redelivered' }));

      queueSyncBillingSelects();
      await service.handleSubscriptionUpdated(buildSubscription({ id: 'sub_redelivered' }));

      const dedupeKeys = emailServiceMock.sendTransactional.mock.calls.map((call) => call[0].dedupeKey);
      expect(dedupeKeys[0]).toBe(dedupeKeys[1]);
    });

    it('does not throw when the owner lookup fails after billing sync has already succeeded', async () => {
      const subscription = buildSubscription({ id: 'sub_owner_lookup_fails' });
      selectMock
        .mockReturnValueOnce(selectWithLimit([]))
        .mockReturnValueOnce(selectWithoutLimit([]))
        .mockReturnValueOnce(selectWithoutLimit([]))
        .mockReturnValueOnce(selectWithLimit([]))
        .mockReturnValueOnce(selectWithLimitRejecting(new Error('db unavailable'))); // findOrganizationOwner

      await expect(service.handleSubscriptionUpdated(subscription)).resolves.toBeUndefined();

      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
    });
  });

  describe('handleSubscriptionDeleted', () => {
    it('sends a SUBSCRIPTION_CHANGED email keyed by subscription id with a deleted suffix', async () => {
      const subscription = buildSubscription({
        id: 'sub_del',
        status: 'canceled',
        metadata: { organizationId: 'org_1' },
      });

      // handleSubscriptionDeleted's own select sequence: getBillingBySubscriptionId,
      // then (metadataOrganizationId present, so resolveOrganizationId is DB-free),
      // then the owner lookup.
      selectMock
        .mockReturnValueOnce(selectWithLimit([]))
        .mockReturnValueOnce(selectWithLimit([ownerRow]));

      await service.handleSubscriptionDeleted(subscription);

      expect(emailServiceMock.sendTransactional).toHaveBeenCalledTimes(1);
      const call = emailServiceMock.sendTransactional.mock.calls[0][0];
      expect(call.userId).toBe('owner-user');
      expect(call.organizationId).toBe('org_1');
      expect(call.dedupeKey).toBe('transactional:subscription-changed:sub_del:deleted');
      expect(call.title).toContain('canceled');
    });

    it('does not send an email (but still cancels billing) when the org has no owner', async () => {
      const subscription = buildSubscription({
        id: 'sub_del2',
        status: 'canceled',
        metadata: { organizationId: 'org_1' },
      });

      selectMock
        .mockReturnValueOnce(selectWithLimit([]))
        .mockReturnValueOnce(selectWithLimit([])); // no owner row

      await expect(service.handleSubscriptionDeleted(subscription)).resolves.toBeUndefined();

      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
      expect(insertMock).toHaveBeenCalled();
    });
  });

  it('gives each lifecycle event a distinct dedupeKey suffix for the same subscription id', async () => {
    const sharedSubscriptionId = 'sub_shared';

    queueSyncBillingSelects();
    await service.handleSubscriptionCreated(buildSubscription({ id: sharedSubscriptionId }));

    queueSyncBillingSelects();
    await service.handleSubscriptionUpdated(buildSubscription({ id: sharedSubscriptionId }));

    selectMock
      .mockReturnValueOnce(selectWithLimit([]))
      .mockReturnValueOnce(selectWithLimit([ownerRow]));
    await service.handleSubscriptionDeleted(
      buildSubscription({
        id: sharedSubscriptionId,
        status: 'canceled',
        metadata: { organizationId: 'org_1' },
      }),
    );

    const dedupeKeys = emailServiceMock.sendTransactional.mock.calls.map((call) => call[0].dedupeKey);
    expect(dedupeKeys).toEqual([
      `transactional:subscription-changed:${sharedSubscriptionId}:activated`,
      `transactional:subscription-changed:${sharedSubscriptionId}:updated:active:small_teams:monthly`,
      `transactional:subscription-changed:${sharedSubscriptionId}:deleted`,
    ]);
    expect(new Set(dedupeKeys).size).toBe(3);
  });

  function buildInvoice(overrides: Partial<Record<string, unknown>> = {}) {
    return {
      id: 'in_1',
      customer: 'cus_1',
      metadata: {},
      parent: {
        type: 'subscription_details',
        subscription_details: { subscription: 'sub_1', metadata: null },
      },
      ...overrides,
    } as unknown as Stripe.Invoice;
  }

  describe('handlePaymentFailed', () => {
    it('resolves the org via the invoice subscription id, then sends a PAYMENT_FAILED email keyed by invoice id', async () => {
      const invoice = buildInvoice({ id: 'in_123' });
      selectMock
        .mockReturnValueOnce(selectWithLimit([{ organizationId: 'org_1', stripeCustomerId: 'cus_1' }])) // getBillingBySubscriptionId
        .mockReturnValueOnce(selectWithLimit([ownerRow])); // findOrganizationOwner

      await service.handlePaymentFailed(invoice);

      expect(emailServiceMock.sendTransactional).toHaveBeenCalledTimes(1);
      const call = emailServiceMock.sendTransactional.mock.calls[0][0];
      expect(call.userId).toBe('owner-user');
      expect(call.organizationId).toBe('org_1');
      expect(call.transactionalKind).toBe('PAYMENT_FAILED');
      expect(call.dedupeKey).toBe('transactional:payment-failed:in_123');
    });

    it('does not send an email when no organization can be resolved for the invoice', async () => {
      const invoice = buildInvoice({
        id: 'in_orphan',
        customer: null,
        parent: null,
      });

      await expect(service.handlePaymentFailed(invoice)).resolves.toBeUndefined();

      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
      expect(selectMock).not.toHaveBeenCalled();
    });

    it('does not send an email when the org has no owner', async () => {
      const invoice = buildInvoice({ id: 'in_456' });
      selectMock
        .mockReturnValueOnce(selectWithLimit([{ organizationId: 'org_1', stripeCustomerId: 'cus_1' }]))
        .mockReturnValueOnce(selectWithLimit([])); // no owner row

      await expect(service.handlePaymentFailed(invoice)).resolves.toBeUndefined();

      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
    });

    it('does not throw (and does not fail the webhook) when the owner lookup fails', async () => {
      const invoice = buildInvoice({ id: 'in_789' });
      selectMock
        .mockReturnValueOnce(selectWithLimit([{ organizationId: 'org_1', stripeCustomerId: 'cus_1' }])) // getBillingBySubscriptionId
        .mockReturnValueOnce(selectWithLimitRejecting(new Error('db unavailable'))); // findOrganizationOwner

      await expect(service.handlePaymentFailed(invoice)).resolves.toBeUndefined();

      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
    });
  });

  describe('handleTrialWillEnd', () => {
    it('resolves the org via subscription metadata, then sends a TRIAL_ENDING email keyed by subscription id', async () => {
      const subscription = buildSubscription({ id: 'sub_trial' });
      selectMock.mockReturnValueOnce(selectWithLimit([ownerRow])); // findOrganizationOwner only (metadata short-circuits resolve)

      await service.handleTrialWillEnd(subscription);

      expect(emailServiceMock.sendTransactional).toHaveBeenCalledTimes(1);
      const call = emailServiceMock.sendTransactional.mock.calls[0][0];
      expect(call.userId).toBe('owner-user');
      expect(call.organizationId).toBe('org_1');
      expect(call.transactionalKind).toBe('TRIAL_ENDING');
      expect(call.dedupeKey).toBe('transactional:trial-ending:sub_trial');
    });

    it('does not send an email when no organization can be resolved for the subscription', async () => {
      const subscription = buildSubscription({
        id: 'sub_orphan_trial',
        customer: null,
        metadata: { targetTier: 'small_teams', billingInterval: 'monthly' }, // no organizationId
      });
      selectMock.mockReturnValueOnce(selectWithLimit([])); // getBillingBySubscriptionId: no match

      await expect(service.handleTrialWillEnd(subscription)).resolves.toBeUndefined();

      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
    });

    it('does not send an email when the org has no owner', async () => {
      const subscription = buildSubscription({ id: 'sub_trial2' });
      selectMock.mockReturnValueOnce(selectWithLimit([])); // no owner row

      await expect(service.handleTrialWillEnd(subscription)).resolves.toBeUndefined();

      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
    });

    it('does not throw (and does not fail the webhook) when the owner lookup fails', async () => {
      const subscription = buildSubscription({ id: 'sub_trial3' });
      selectMock.mockReturnValueOnce(selectWithLimitRejecting(new Error('db unavailable'))); // findOrganizationOwner

      await expect(service.handleTrialWillEnd(subscription)).resolves.toBeUndefined();

      expect(emailServiceMock.sendTransactional).not.toHaveBeenCalled();
    });
  });
});
