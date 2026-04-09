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

  it('keeps AI and recording available for multi-member free orgs until quota is exhausted', async () => {
    billingServiceMock.getStatus.mockResolvedValue({ subscribed: false });

    const selectChain = {
      from: jest
        .fn()
        .mockReturnValueOnce({
          where: jest.fn().mockResolvedValue([{ count: 2 }]),
        })
        .mockReturnValueOnce({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([
              {
                meetingsUsed: 1,
                aiActionsUsed: 3,
                periodStart: new Date('2026-04-01T00:00:00.000Z'),
                periodEnd: new Date('2026-05-01T00:00:00.000Z'),
              },
            ]),
          }),
        }),
    };

    drizzleServiceMock.db.select.mockReturnValue(selectChain);

    const result = await service.getEntitlement('org-1');

    expect(result.requiresSubscription).toBe(true);
    expect(result.gates.canUseAI).toBe(true);
    expect(result.gates.canRecord).toBe(true);
    expect(result.gates.reason).toBeUndefined();
  });

  it('blocks AI and recording when free quota is exhausted', async () => {
    billingServiceMock.getStatus.mockResolvedValue({ subscribed: false });

    const selectChain = {
      from: jest
        .fn()
        .mockReturnValueOnce({
          where: jest.fn().mockResolvedValue([{ count: 1 }]),
        })
        .mockReturnValueOnce({
          where: jest.fn().mockReturnValue({
            limit: jest.fn().mockResolvedValue([
              {
                meetingsUsed: 10,
                aiActionsUsed: 100,
                periodStart: new Date('2026-04-01T00:00:00.000Z'),
                periodEnd: new Date('2026-05-01T00:00:00.000Z'),
              },
            ]),
          }),
        }),
    };

    drizzleServiceMock.db.select.mockReturnValue(selectChain);

    const result = await service.getEntitlement('org-2');

    expect(result.requiresSubscription).toBe(true);
    expect(result.gates.canUseAI).toBe(false);
    expect(result.gates.canRecord).toBe(false);
    expect(result.gates.reason).toBe('FREE_QUOTA_EXCEEDED');
  });
});
