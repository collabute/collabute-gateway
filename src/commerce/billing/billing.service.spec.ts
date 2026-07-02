import { Test, TestingModule } from '@nestjs/testing';
import { BillingService } from './billing.service';
import { EntitlementCacheService } from './entitlement-cache.service';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';

jest.mock('@workos-inc/node', () => ({
  WorkOS: jest.fn().mockImplementation(() => ({})),
}));

const subscriptionsRetrieve = jest.fn();
jest.mock('stripe', () =>
  jest.fn().mockImplementation(() => ({
    subscriptions: { retrieve: subscriptionsRetrieve },
  })),
);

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
      return undefined;
    }),
  };

  const entitlementCacheMock = {
    invalidate: jest.fn(),
    getOrCompute: jest.fn(),
    clear: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();
    selectResult.rows = [paidButFreeRow];

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        BillingService,
        { provide: DrizzleService, useValue: drizzleServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
        { provide: EntitlementCacheService, useValue: entitlementCacheMock },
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

  it('reconcileAllStaleRows schedules reconciles only for inconsistent rows', async () => {
    subscriptionsRetrieve.mockReturnValue(new Promise(() => {}));
    selectResult.rows = [
      paidButFreeRow,
      { ...paidButFreeRow, organizationId: 'org-ok', currentTier: 'small_teams' },
    ];

    await service.reconcileAllStaleRows();

    expect(subscriptionsRetrieve).toHaveBeenCalledTimes(1);
  });
});
