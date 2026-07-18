import { BadRequestException, ServiceUnavailableException } from '@nestjs/common';
import { ConfigService } from '@/core/config/config.service';
import { DrizzleService } from '@/database/drizzle.service';
import { BillingService } from './billing.service';
import { UpgradeRequestDeliveryStore } from './upgrade-request-delivery.store';
import { UpgradeRequestService } from './upgrade-request.service';

function selectChain(rows: unknown[]) {
  const builder: Record<string, unknown> = {};
  builder.from = jest.fn(() => builder);
  builder.where = jest.fn(() => builder);
  builder.limit = jest.fn(() => Promise.resolve(rows));
  builder.then = (resolve: (value: unknown[]) => unknown) => Promise.resolve(rows).then(resolve);
  return builder;
}

describe('UpgradeRequestService', () => {
  const selectMock = jest.fn();
  const billingService = { getStatus: jest.fn() };
  const deliveryStore = {
    claimDailyRequest: jest.fn(),
    ensureRecipients: jest.fn(),
    getSummary: jest.fn(),
    resumeDeliveries: jest.fn(),
  };
  const configService = {
    get: jest.fn((key: string) =>
      key === 'FRONTEND_URL' ? 'https://app.collabute.com/' : undefined,
    ),
  };
  let service: UpgradeRequestService;

  beforeEach(() => {
    jest.clearAllMocks();
    billingService.getStatus.mockResolvedValue({ currentTier: 'free' });
    deliveryStore.claimDailyRequest.mockResolvedValue({
      request: { id: 'request-1', targetTier: 'small_teams', feature: 'Meeting bot' },
      isNew: true,
    });
    deliveryStore.ensureRecipients.mockResolvedValue(undefined);
    deliveryStore.getSummary.mockResolvedValue({
      delivered: 0,
      pending: 2,
      processing: 0,
      failed: 0,
    });
    deliveryStore.resumeDeliveries.mockImplementation(
      async (_requestId: string, notificationFor: (userId: string) => unknown) => {
        notificationFor('admin-1');
        notificationFor('owner-1');
        return { delivered: 2, pending: 0, processing: 0, failed: 0 };
      },
    );
    selectMock
      .mockReturnValueOnce(selectChain([{ name: 'Mup', email: 'mup@example.com' }]))
      .mockReturnValueOnce(
        selectChain([
          { userId: 'admin-1' },
          { userId: 'admin-1' },
          { userId: 'owner-1' },
          { userId: 'requester-1' },
        ]),
      );

    service = new UpgradeRequestService(
      { db: { select: selectMock } } as unknown as DrizzleService,
      billingService as unknown as BillingService,
      configService as unknown as ConfigService,
      deliveryStore as unknown as UpgradeRequestDeliveryStore,
    );
  });

  it('deduplicates recipients and builds durable actionable deliveries', async () => {
    const result = await service.requestUpgrade('requester-1', 'org-1', {
      targetTier: 'small_teams',
      feature: 'Meeting bot',
    });

    expect(deliveryStore.ensureRecipients).toHaveBeenCalledWith('request-1', [
      'admin-1',
      'owner-1',
    ]);
    expect(result).toEqual({ requested: true, alreadyRequested: false, notifiedAdmins: 2 });
    const notificationFor = deliveryStore.resumeDeliveries.mock.calls[0][1];
    expect(notificationFor('admin-1')).toEqual(
      expect.objectContaining({
        userId: 'admin-1',
        actionUrl: 'https://app.collabute.com/app/settings#billing',
        sourceId: 'request-1',
      }),
    );
  });

  it('resumes a same-day request while failed deliveries remain', async () => {
    deliveryStore.claimDailyRequest.mockResolvedValue({
      request: { id: 'request-1', targetTier: 'small_teams', feature: null },
      isNew: false,
    });
    deliveryStore.getSummary.mockResolvedValue({
      delivered: 1,
      pending: 0,
      processing: 0,
      failed: 1,
    });
    deliveryStore.resumeDeliveries.mockResolvedValue({
      delivered: 2,
      pending: 0,
      processing: 0,
      failed: 0,
    });

    const result = await service.requestUpgrade('requester-1', 'org-1', {
      targetTier: 'small_teams',
    });

    expect(deliveryStore.resumeDeliveries).toHaveBeenCalled();
    expect(result).toEqual({ requested: true, alreadyRequested: false, notifiedAdmins: 2 });
  });

  it('returns alreadyRequested only after all recipient deliveries completed', async () => {
    deliveryStore.claimDailyRequest.mockResolvedValue({
      request: { id: 'request-1', targetTier: 'small_teams', feature: null },
      isNew: false,
    });
    deliveryStore.getSummary.mockResolvedValue({
      delivered: 2,
      pending: 0,
      processing: 0,
      failed: 0,
    });

    const result = await service.requestUpgrade('requester-1', 'org-1', {
      targetTier: 'small_teams',
    });

    expect(result).toEqual({ requested: false, alreadyRequested: true, notifiedAdmins: 0 });
    expect(deliveryStore.resumeDeliveries).not.toHaveBeenCalled();
  });

  it('surfaces partial delivery failure so the client can retry', async () => {
    deliveryStore.resumeDeliveries.mockResolvedValue({
      delivered: 1,
      pending: 0,
      processing: 0,
      failed: 1,
    });

    await expect(
      service.requestUpgrade('requester-1', 'org-1', { targetTier: 'small_teams' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it('keeps a concurrent in-flight retry retryable instead of reporting success', async () => {
    deliveryStore.resumeDeliveries.mockResolvedValue({
      delivered: 1,
      pending: 0,
      processing: 1,
      failed: 0,
    });

    await expect(
      service.requestUpgrade('requester-1', 'org-1', { targetTier: 'small_teams' }),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
  });

  it.each([
    ['small_teams', 'small_teams'],
    ['big_teams', 'small_teams'],
  ] as const)('rejects non-upward tier %s -> %s', async (currentTier, targetTier) => {
    billingService.getStatus.mockResolvedValue({ currentTier });

    await expect(
      service.requestUpgrade('requester-1', 'org-1', { targetTier }),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(deliveryStore.claimDailyRequest).not.toHaveBeenCalled();
  });
});
