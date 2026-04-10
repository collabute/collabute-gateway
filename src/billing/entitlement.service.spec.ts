import { Test, TestingModule } from '@nestjs/testing';
import { EntitlementService } from './entitlement.service';
import { DrizzleService } from '@/database/drizzle.service';
import { BillingService } from './billing.service';

describe('EntitlementService', () => {
  let service: EntitlementService;

  const drizzleServiceMock = {
    db: {
      select: jest.fn(),
      insert: jest.fn(() => ({ values: jest.fn(() => ({ onConflictDoNothing: jest.fn() })) })),
      update: jest.fn(() => ({ set: jest.fn(() => ({ where: jest.fn() })) })),
    },
  };

  const billingServiceMock = {
    getStatus: jest.fn(),
    getReservedTeamCounts: jest.fn(),
  };

  beforeEach(async () => {
    jest.clearAllMocks();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        EntitlementService,
        { provide: DrizzleService, useValue: drizzleServiceMock },
        { provide: BillingService, useValue: billingServiceMock },
      ],
    }).compile();

    service = module.get<EntitlementService>(EntitlementService);
  });

  function mockUsageCounter(values?: {
    meetingsUsed?: number;
    aiActionsUsed?: number;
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
              periodStart: new Date(values?.periodStart ?? '2026-04-01T00:00:00.000Z'),
              periodEnd: new Date(values?.periodEnd ?? '2026-05-01T00:00:00.000Z'),
            },
          ]),
        }),
      }),
    };

    drizzleServiceMock.db.select.mockReturnValue(selectChain);
  }

  it('requires Small Teams as soon as reserved team size reaches 2', async () => {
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
    expect(result.gates.reason).toBe('SMALL_TEAMS_PLAN_REQUIRED');
  });

  it('requires Big Teams when reserved team size reaches 5', async () => {
    billingServiceMock.getStatus.mockResolvedValue({
      subscribed: true,
      status: 'active',
      currentTier: 'small_teams',
      billingInterval: 'monthly',
      pendingTierChange: null,
    });
    billingServiceMock.getReservedTeamCounts.mockResolvedValue({
      acceptedMemberCount: 4,
      pendingInviteCount: 1,
      billingTeamSize: 5,
    });
    mockUsageCounter();

    const result = await service.getEntitlement('org-big');

    expect(result.requiredTier).toBe('big_teams');
    expect(result.requiresPlanUpgrade).toBe(true);
    expect(result.gates.canUseAI).toBe(false);
    expect(result.gates.reason).toBe('BIG_TEAMS_PLAN_REQUIRED');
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
    mockUsageCounter({ meetingsUsed: 10, aiActionsUsed: 100 });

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
});
