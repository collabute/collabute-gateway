import type { EmailService } from '@/core/email/email.service';
import type { DrizzleService } from '@/database/drizzle.service';
import { UpgradeRequestDeliveryStore } from './upgrade-request-delivery.store';

type Candidate = {
  id: string;
  recipientUserId: string;
  notificationId: string;
  status: 'PENDING' | 'PROCESSING' | 'DELIVERED' | 'FAILED';
  attemptCount: number;
  leaseExpiresAt: Date | null;
};

type StoreInternals = {
  listCandidates(requestId: string): Promise<Candidate[]>;
  claimDelivery(deliveryId: string): Promise<Candidate | null>;
  ensureNotification(notificationId: string, input: unknown): Promise<void>;
  markDelivered(deliveryId: string, claimGeneration: number): Promise<boolean>;
  markFailed(deliveryId: string, claimGeneration: number, error: unknown): Promise<boolean>;
};

const summary = (delivered: number, failed = 0, processing = 0, pending = 0) => ({
  delivered,
  failed,
  processing,
  pending,
});

function delivery(id: string, userId: string, status: Candidate['status'] = 'FAILED'): Candidate {
  return {
    id,
    recipientUserId: userId,
    notificationId: `notification-${id}`,
    status,
    attemptCount: 1,
    leaseExpiresAt: status === 'PROCESSING' ? new Date(0) : null,
  };
}

function sqlParams(chunk: unknown): unknown[] {
  if (!chunk || typeof chunk !== 'object') return [];
  const value = chunk as {
    constructor?: { name?: string };
    value?: unknown;
    queryChunks?: unknown[];
  };
  if (value.constructor?.name === 'Param') return [value.value];
  return value.queryChunks?.flatMap(sqlParams) ?? [];
}

describe('UpgradeRequestDeliveryStore resumable outbox', () => {
  const emailService = { sendForNotification: jest.fn() };
  let store: UpgradeRequestDeliveryStore;

  beforeEach(() => {
    jest.clearAllMocks();
    store = new UpgradeRequestDeliveryStore(
      { db: {} } as unknown as DrizzleService,
      emailService as unknown as EmailService,
    );
  });

  function stubPersistence() {
    const internals = store as unknown as StoreInternals;
    const ensureNotification = jest
      .spyOn(internals, 'ensureNotification')
      .mockResolvedValue(undefined);
    const markDelivered = jest.spyOn(internals, 'markDelivered').mockResolvedValue(true);
    const markFailed = jest.spyOn(internals, 'markFailed').mockResolvedValue(true);
    return { ensureNotification, markDelivered, markFailed };
  }

  const notificationFor = (userId: string) => ({
    userId,
    organizationId: 'org-1',
    type: 'UPGRADE_REQUESTED' as const,
    title: 'Upgrade requested',
  });

  it('retries only the failed recipient after a partial fan-out', async () => {
    const first = delivery('d1', 'admin-1', 'PENDING');
    const second = delivery('d2', 'admin-2', 'PENDING');
    const internals = store as unknown as StoreInternals;
    jest
      .spyOn(internals, 'listCandidates')
      .mockResolvedValueOnce([first, second])
      .mockResolvedValueOnce([{ ...second, status: 'FAILED' }]);
    jest
      .spyOn(internals, 'claimDelivery')
      .mockImplementation(async (id: string) => (id === 'd1' ? first : second));
    const persistence = stubPersistence();
    jest
      .spyOn(store, 'getSummary')
      .mockResolvedValueOnce(summary(1, 1))
      .mockResolvedValueOnce(summary(2));
    emailService.sendForNotification.mockImplementation(async (input: { userId: string }) => {
      if (input.userId === 'admin-2' && emailService.sendForNotification.mock.calls.length === 2) {
        throw new Error('queue unavailable');
      }
    });

    const firstAttempt = await store.resumeDeliveries('request-1', notificationFor);
    const retry = await store.resumeDeliveries('request-1', notificationFor);

    expect(firstAttempt).toEqual(summary(1, 1));
    expect(retry).toEqual(summary(2));
    expect(persistence.markDelivered).toHaveBeenCalledWith('d1', 1);
    expect(persistence.markFailed).toHaveBeenCalledWith('d2', 1, expect.any(Error));
    expect(persistence.markDelivered).toHaveBeenCalledWith('d2', 1);
    expect(persistence.ensureNotification).toHaveBeenCalledTimes(3);
    expect(
      emailService.sendForNotification.mock.calls.filter(([input]) => input.userId === 'admin-1'),
    ).toHaveLength(1);
  });

  it('lets only one concurrent retry claim a failed delivery', async () => {
    const failed = delivery('d1', 'admin-1');
    const internals = store as unknown as StoreInternals;
    jest.spyOn(internals, 'listCandidates').mockResolvedValue([failed]);
    jest
      .spyOn(internals, 'claimDelivery')
      .mockResolvedValueOnce(failed)
      .mockResolvedValueOnce(null);
    const persistence = stubPersistence();
    jest.spyOn(store, 'getSummary').mockResolvedValue(summary(1));
    emailService.sendForNotification.mockResolvedValue(undefined);

    await Promise.all([
      store.resumeDeliveries('request-1', notificationFor),
      store.resumeDeliveries('request-1', notificationFor),
    ]);

    expect(emailService.sendForNotification).toHaveBeenCalledTimes(1);
    expect(persistence.ensureNotification).toHaveBeenCalledTimes(1);
    expect(persistence.markDelivered).toHaveBeenCalledTimes(1);
  });

  it('recovers an expired processing lease after a crash with the same notification id', async () => {
    const crashed = delivery('d1', 'admin-1', 'PROCESSING');
    const internals = store as unknown as StoreInternals;
    jest.spyOn(internals, 'listCandidates').mockResolvedValue([crashed]);
    jest.spyOn(internals, 'claimDelivery').mockResolvedValue(crashed);
    const persistence = stubPersistence();
    jest.spyOn(store, 'getSummary').mockResolvedValue(summary(1));
    emailService.sendForNotification.mockResolvedValue(undefined);

    await store.resumeDeliveries('request-1', notificationFor);

    expect(persistence.ensureNotification).toHaveBeenCalledWith(
      'notification-d1',
      expect.objectContaining({ userId: 'admin-1' }),
    );
    expect(emailService.sendForNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'admin-1' }),
      'notification-d1',
    );
    expect(persistence.markDelivered).toHaveBeenCalledWith('d1', 1);
  });

  it('persists terminal delivery transitions and clears the processing lease', async () => {
    const returning = jest.fn().mockResolvedValue([{ id: 'updated' }]);
    const where = jest.fn(() => ({ returning }));
    const set = jest.fn(() => ({ where }));
    const durableStore = new UpgradeRequestDeliveryStore(
      { db: { update: jest.fn(() => ({ set })) } } as unknown as DrizzleService,
      emailService as unknown as EmailService,
    );
    const internals = durableStore as unknown as StoreInternals;

    await internals.markDelivered('d1', 3);
    await internals.markFailed('d2', 4, new Error('queue unavailable'));

    expect(set).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        status: 'DELIVERED',
        deliveredAt: expect.any(Date),
        leaseExpiresAt: null,
        lastError: null,
      }),
    );
    expect(set).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        status: 'FAILED',
        leaseExpiresAt: null,
        lastError: 'queue unavailable',
      }),
    );
  });

  it('fences stale worker completion after an expired lease is reclaimed', async () => {
    const state = {
      id: 'd1',
      recipientUserId: 'admin-1',
      notificationId: 'notification-d1',
      status: 'PROCESSING' as Candidate['status'],
      attemptCount: 1,
      leaseExpiresAt: new Date(0) as Date | null,
    };
    const update = jest.fn(() => ({
      set: (values: Record<string, unknown>) => ({
        where: (condition: unknown) => ({
          returning: async () => {
            const params = sqlParams(condition);
            const generation = params.find((param): param is number => typeof param === 'number');

            if (values.status === 'PROCESSING') {
              state.attemptCount += 1;
              state.leaseExpiresAt = values.leaseExpiresAt as Date;
              return [{ ...state }];
            }
            if (
              state.status !== 'PROCESSING' ||
              generation === undefined ||
              generation !== state.attemptCount
            ) {
              return [];
            }
            state.status = values.status as Candidate['status'];
            state.leaseExpiresAt = (values.leaseExpiresAt as Date | null) ?? null;
            return [{ id: state.id }];
          },
        }),
      }),
    }));
    const fencedStore = new UpgradeRequestDeliveryStore(
      { db: { update } } as unknown as DrizzleService,
      emailService as unknown as EmailService,
    );
    const internals = fencedStore as unknown as StoreInternals;

    const workerB = await internals.claimDelivery('d1');
    const staleWorkerAFailed = await internals.markFailed('d1', 1, new Error('late failure'));
    const workerBDelivered = await internals.markDelivered('d1', workerB!.attemptCount);
    const staleWorkerACompleted = await internals.markDelivered('d1', 1);

    expect(workerB?.attemptCount).toBe(2);
    expect(staleWorkerAFailed).toBe(false);
    expect(workerBDelivered).toBe(true);
    expect(staleWorkerACompleted).toBe(false);
    expect(state).toMatchObject({ status: 'DELIVERED', attemptCount: 2 });
  });
});
