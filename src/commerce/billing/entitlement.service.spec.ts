import { Test, TestingModule } from '@nestjs/testing';
import { EntitlementService } from './entitlement.service';
import { EntitlementCacheService } from './entitlement-cache.service';
import { DrizzleService } from '@/database/drizzle.service';
import { ConfigService } from '@/core/config/config.service';
import { BillingService } from './billing.service';

describe('EntitlementService', () => {
  let service: EntitlementService;
  let cache: EntitlementCacheService;

  const drizzleServiceMock = {
    db: {
      select: jest.fn(),
      insert: jest.fn(() => ({ values: jest.fn(() => ({ onConflictDoNothing: jest.fn() })) })),
      update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn() })) })),
      transaction: jest.fn(),
    },
  };

  const billingServiceMock = {
    getStatus: jest.fn(),
    getReservedTeamCounts: jest.fn(),
  };

  const configServiceMock = {
    get: jest.fn((key: string) => (key === 'ENTITLEMENT_CACHE_TTL_MS' ? 30_000 : undefined)),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EntitlementService,
        EntitlementCacheService,
        { provide: DrizzleService, useValue: drizzleServiceMock },
        { provide: ConfigService, useValue: configServiceMock },
        { provide: BillingService, useValue: billingServiceMock },
      ],
    }).compile();

    service = module.get<EntitlementService>(EntitlementService);
    cache = module.get<EntitlementCacheService>(EntitlementCacheService);
  });

  function mockUsageCounter(values?: {
    meetingsUsed?: number;
    aiActionsUsed?: number;
    captureSessionsUsed?: number;
    captureMinutesUsed?: number;
    periodStart?: string;
    periodEnd?: string;
  }) {
    const selectChain = {
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({
          limit: jest.fn().mockResolvedValue([
            {
              meetingsUsed: values?.meetingsUsed ?? 0,
              aiActionsUsed: values?.aiActionsUsed ?? 0,
              captureSessionsUsed: values?.captureSessionsUsed ?? 0,
              captureMinutesUsed: values?.captureMinutesUsed ?? 0,
              periodStart: new Date(values?.periodStart ?? '2026-04-01T00:00:00.000Z'),
              periodEnd: new Date(values?.periodEnd ?? '2026-05-01T00:00:00.000Z'),
            },
          ]),
        }),
      }),
    };

    drizzleServiceMock.db.select.mockReturnValue(selectChain);
  }

  it('requires Teams as soon as reserved team size reaches 2', async () => {
    billingServiceMock.getStatus.mockResolvedValue({
      subscribed: false,
      currentTier: 'free',
      pendingTierChange: null,
    });
    billingServiceMock.getReservedTeamCounts.mockResolvedValue({
      acceptedMemberCount: 1,
      pendingInviteCount: 1,
      billingTeamSize: 2,
    });
    mockUsageCounter();

    const result = await service.getEntitlement('org-small');

    expect(result.requiredTier).toBe('small_teams');
    expect(result.requiresPlanUpgrade).toBe(true);
    expect(result.gates.canRecord).toBe(false);
    expect(result.gates.reason).toBe('TEAMS_PLAN_REQUIRED');
  });

  it('keeps Teams available when reserved team size reaches 5', async () => {
    billingServiceMock.getStatus.mockResolvedValue({
      subscribed: true,
      status: 'active',
      currentTier: 'small_teams',
      billingInterval: 'monthly',
      seatQuantity: 5,
      legacyPricing: false,
      pendingTierChange: null,
    });
    billingServiceMock.getReservedTeamCounts.mockResolvedValue({
      acceptedMemberCount: 4,
      pendingInviteCount: 1,
      billingTeamSize: 5,
    });
    mockUsageCounter();

    const result = await service.getEntitlement('org-big');

    expect(result.requiredTier).toBe('small_teams');
    expect(result.requiresPlanUpgrade).toBe(false);
    expect(result.gates.canUseAI).toBe(true);
    expect(result.seats).toEqual({ purchased: 5, reserved: 5, minimum: 1 });
  });

  it('preserves the five-seat cap for legacy Teams subscriptions', async () => {
    billingServiceMock.getStatus.mockResolvedValue({
      subscribed: true,
      status: 'active',
      currentTier: 'small_teams',
      billingInterval: 'monthly',
      legacyPricing: true,
      pendingTierChange: null,
    });
    billingServiceMock.getReservedTeamCounts.mockResolvedValue({
      acceptedMemberCount: 6,
      pendingInviteCount: 0,
      billingTeamSize: 6,
    });
    mockUsageCounter();

    const result = await service.getEntitlement('org-legacy');

    expect(result.requiredTier).toBe('big_teams');
    expect(result.requiresPlanUpgrade).toBe(true);
    expect(result.seats).toBeUndefined();
  });

  it('blocks solo free workspaces when free quota is exhausted', async () => {
    billingServiceMock.getStatus.mockResolvedValue({
      subscribed: false,
      currentTier: 'free',
      pendingTierChange: null,
    });
    billingServiceMock.getReservedTeamCounts.mockResolvedValue({
      acceptedMemberCount: 1,
      pendingInviteCount: 0,
      billingTeamSize: 1,
    });
    mockUsageCounter({ meetingsUsed: 30, aiActionsUsed: 100 });

    const result = await service.getEntitlement('org-free');

    expect(result.requiredTier).toBe('free');
    expect(result.requiresPlanUpgrade).toBe(true);
    expect(result.gates.canRecord).toBe(false);
    expect(result.gates.reason).toBe('FREE_QUOTA_EXCEEDED');
  });

  it('blocks paid features when billing is past due', async () => {
    billingServiceMock.getStatus.mockResolvedValue({
      subscribed: false,
      status: 'past_due',
      currentTier: 'small_teams',
      billingInterval: 'annual',
      pendingTierChange: null,
    });
    billingServiceMock.getReservedTeamCounts.mockResolvedValue({
      acceptedMemberCount: 3,
      pendingInviteCount: 0,
      billingTeamSize: 3,
    });
    mockUsageCounter();

    const result = await service.getEntitlement('org-past-due');

    expect(result.requiresPlanUpgrade).toBe(true);
    expect(result.gates.canUsePremiumIntegrations).toBe(false);
    expect(result.gates.reason).toBe('PAST_DUE');
  });

  it('does not fabricate a free entitlement when billing status is unavailable', async () => {
    billingServiceMock.getStatus.mockRejectedValue(new Error('billing query timed out'));
    billingServiceMock.getReservedTeamCounts.mockResolvedValue({
      acceptedMemberCount: 2,
      pendingInviteCount: 0,
      billingTeamSize: 2,
    });
    mockUsageCounter();

    await expect(service.getEntitlement('org-billing-unavailable')).rejects.toThrow(
      'billing query timed out',
    );
  });

  it('exposes meeting capture gating and usage through the existing entitlement model', async () => {
    billingServiceMock.getStatus.mockResolvedValue({
      subscribed: true,
      status: 'active',
      currentTier: 'small_teams',
      pendingTierChange: null,
    });
    billingServiceMock.getReservedTeamCounts.mockResolvedValue({
      acceptedMemberCount: 2,
      pendingInviteCount: 0,
      billingTeamSize: 2,
    });
    mockUsageCounter({ captureSessionsUsed: 4, captureMinutesUsed: 137 });

    const result = await service.getEntitlement('org-capture');

    expect(result.gates.canUseMeetingCapture).toBe(true);
    expect(result.usage).toMatchObject({ captureSessionsUsed: 4, captureMinutesUsed: 137 });
    expect(result.capturePolicy).toEqual({
      gating: 'CORE_ENTITLEMENT',
      metering: 'METERED_UNCAPPED',
    });
  });

  describe('capture usage metering', () => {
    function mockCaptureTransaction(inserted: boolean) {
      const updateWhere = jest.fn().mockResolvedValue(undefined);
      const tx = {
        insert: jest
          .fn()
          .mockReturnValueOnce({
            values: jest.fn(() => ({
              onConflictDoNothing: jest.fn(() => ({
                returning: jest.fn().mockResolvedValue(inserted ? [{ id: 'usage_1' }] : []),
              })),
            })),
          })
          .mockReturnValueOnce({
            values: jest.fn(() => ({
              onConflictDoNothing: jest.fn().mockResolvedValue(undefined),
            })),
          }),
        update: jest.fn(() => ({
          set: jest.fn(() => ({ where: updateWhere })),
        })),
      };
      drizzleServiceMock.db.transaction.mockImplementationOnce(
        async (callback: (transaction: typeof tx) => Promise<boolean>) => callback(tx),
      );
      return { tx, updateWhere };
    }

    it('claims a session event and increments counters once in the same transaction', async () => {
      const { tx, updateWhere } = mockCaptureTransaction(true);

      await expect(
        service.incrementCaptureUsage('org_1', 'session_1', 'completed:v1', 12.2),
      ).resolves.toBe(true);

      expect(tx.insert).toHaveBeenCalledTimes(2);
      expect(updateWhere).toHaveBeenCalledTimes(1);
    });

    it('does not increment or invalidate for a retried usage event', async () => {
      const invalidate = jest.spyOn(cache, 'invalidate');
      const { tx, updateWhere } = mockCaptureTransaction(false);

      await expect(
        service.incrementCaptureUsage('org_1', 'session_1', 'completed:v1', 12.2),
      ).resolves.toBe(false);

      expect(tx.insert).toHaveBeenCalledTimes(1);
      expect(updateWhere).not.toHaveBeenCalled();
      expect(invalidate).not.toHaveBeenCalled();
    });
  });

  describe('caching', () => {
    const mockFreeOrg = () => {
      billingServiceMock.getStatus.mockResolvedValue({
        subscribed: false,
        currentTier: 'free',
        pendingTierChange: null,
      });
      billingServiceMock.getReservedTeamCounts.mockResolvedValue({
        acceptedMemberCount: 1,
        pendingInviteCount: 0,
        billingTeamSize: 1,
      });
      mockUsageCounter();
    };

    it('serves repeated calls within the TTL from cache (one compute)', async () => {
      mockFreeOrg();

      await service.getEntitlement('org-cached');
      await service.getEntitlement('org-cached');

      expect(billingServiceMock.getStatus).toHaveBeenCalledTimes(1);
    });

    it('deduplicates concurrent calls into a single compute', async () => {
      mockFreeOrg();
      let resolveStatus!: (value: unknown) => void;
      billingServiceMock.getStatus.mockReturnValue(
        new Promise((resolve) => {
          resolveStatus = resolve;
        }),
      );

      const first = service.getEntitlement('org-concurrent');
      const second = service.getEntitlement('org-concurrent');
      resolveStatus({ subscribed: false, currentTier: 'free', pendingTierChange: null });

      const [a, b] = await Promise.all([first, second]);
      expect(a).toEqual(b);
      expect(billingServiceMock.getStatus).toHaveBeenCalledTimes(1);
    });

    it('recomputes after invalidate', async () => {
      mockFreeOrg();

      await service.getEntitlement('org-invalidate');
      cache.invalidate('org-invalidate');
      await service.getEntitlement('org-invalidate');

      expect(billingServiceMock.getStatus).toHaveBeenCalledTimes(2);
    });

    it('recomputes after a usage increment busts the cache', async () => {
      mockFreeOrg();

      await service.getEntitlement('org-usage');
      await service.incrementMeetingsUsed('org-usage');
      await service.getEntitlement('org-usage');

      expect(billingServiceMock.getStatus).toHaveBeenCalledTimes(2);
    });

    it('caches per organization', async () => {
      mockFreeOrg();

      await service.getEntitlement('org-a');
      await service.getEntitlement('org-b');

      expect(billingServiceMock.getStatus).toHaveBeenCalledTimes(2);
    });
  });
});
