import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@/core/config/config.service';
import { EmailService } from '@/core/email/email.service';
import { DrizzleService } from '@/database/drizzle.service';
import { NotificationPreferencesService } from '@/product/inbox/notification-preferences.service';
import { LifecycleNudgeService } from './lifecycle-nudge.service';

function selectBuilder(rows: unknown[]) {
  const builder: Record<string, jest.Mock> = {};
  const resolve = () => Promise.resolve(rows);
  builder.from = jest.fn(() => builder);
  builder.innerJoin = jest.fn(() => builder);
  builder.where = jest.fn(() => builder);
  builder.orderBy = jest.fn(() => builder);
  builder.limit = jest.fn(resolve);
  return builder;
}

describe('LifecycleNudgeService', () => {
  const signupAt = new Date('2026-08-01T00:00:00.000Z');
  const user = { id: 'user_1', email: 'ada@example.com', createdAt: signupAt };

  const selectMock = jest.fn();
  const getDeliveryMode = jest.fn();
  const sendTransactional = jest.fn();
  const getConfig = jest.fn((key: string) => {
    if (key === 'WORKOS_API_KEY') return 'wk_test';
    if (key === 'FRONTEND_URL') return 'https://app.collabute.ai';
    if (key === 'LANDING_URL') return 'https://collabute.ai';
    return undefined;
  });

  let service: LifecycleNudgeService;
  let getUser: jest.Mock;

  beforeEach(async () => {
    jest.clearAllMocks();
    getDeliveryMode.mockResolvedValue('IMMEDIATE');
    sendTransactional.mockResolvedValue(undefined);
    getUser = jest.fn().mockRejectedValue(new Error('workos down'));

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        LifecycleNudgeService,
        { provide: DrizzleService, useValue: { db: { select: selectMock } } },
        { provide: ConfigService, useValue: { get: getConfig } },
        { provide: EmailService, useValue: { sendTransactional } },
        { provide: NotificationPreferencesService, useValue: { getDeliveryMode } },
      ],
    }).compile();

    service = module.get(LifecycleNudgeService);
    (
      service as unknown as {
        workos: { userManagement: { getUser: jest.Mock } };
      }
    ).workos = { userManagement: { getUser } };
  });

  function queueSelects(...rowSets: unknown[][]) {
    for (const rows of rowSets) {
      selectMock.mockImplementationOnce(() => selectBuilder(rows));
    }
  }

  it('skips when no identity is provided', async () => {
    const result = await service.handleNudge({ step: 'day_2' });
    expect(result).toEqual({ accepted: true, skipped: true, reason: 'missing_identity' });
    expect(selectMock).not.toHaveBeenCalled();
    expect(sendTransactional).not.toHaveBeenCalled();
  });

  it('skips when the user cannot be resolved', async () => {
    queueSelects([]);
    const result = await service.handleNudge({ email: 'ghost@example.com', step: 'day_2' });
    expect(result).toEqual({ accepted: true, skipped: true, reason: 'user_not_found' });
    expect(sendTransactional).not.toHaveBeenCalled();
  });

  it('skips when product tips are opted out', async () => {
    queueSelects([user]);
    getDeliveryMode.mockResolvedValueOnce('OFF');

    const result = await service.handleNudge({ email: 'ada@example.com', step: 'day_2' });

    expect(result).toEqual({ accepted: true, skipped: true, reason: 'prefs_off' });
    expect(getDeliveryMode).toHaveBeenCalledWith('user_1', 'PRODUCT_TIPS');
    expect(sendTransactional).not.toHaveBeenCalled();
  });

  it('skips when the user already recorded a meeting', async () => {
    queueSelects([user], [{ id: 'meeting_1' }], [], []);

    const result = await service.handleNudge({ userId: 'user_1', step: 'day_2' });

    expect(result).toEqual({ accepted: true, skipped: true, reason: 'already_activated' });
    expect(sendTransactional).not.toHaveBeenCalled();
  });

  it('sends the never_returned variant when they only have the signup session', async () => {
    queueSelects([user], [], [], [], [{ createdAt: signupAt }]);

    const result = await service.handleNudge({ email: 'ada@example.com', step: 'day_2' });

    expect(result).toEqual({
      accepted: true,
      skipped: false,
      userId: 'user_1',
      variant: 'never_returned',
      step: 'day_2',
    });
    expect(sendTransactional).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user_1',
        transactionalKind: 'LIFECYCLE_NUDGE',
        category: 'PRODUCT_TIPS',
        dedupeKey: 'lifecycle-nudge:user_1:day_2',
        title: 'Finish setting up Collabute',
        actionUrl: 'https://app.collabute.ai',
        metadata: expect.objectContaining({
          variant: 'never_returned',
          actionLabel: 'Open Collabute',
        }),
      }),
    );
  });

  it('sends the never_recorded variant when they came back after signup', async () => {
    queueSelects(
      [user],
      [],
      [],
      [],
      [
        { createdAt: new Date('2026-08-03T00:00:00.000Z') },
        { createdAt: signupAt },
      ],
    );

    const result = await service.handleNudge({ distinctId: 'user_1', step: 'day_2' });

    expect(result).toEqual({
      accepted: true,
      skipped: false,
      userId: 'user_1',
      variant: 'never_recorded',
      step: 'day_2',
    });
    expect(sendTransactional).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Record your first meeting',
        metadata: expect.objectContaining({
          variant: 'never_recorded',
          actionLabel: 'Record a meeting',
        }),
      }),
    );
  });

  it('treats a later WorkOS sign-in as a return when local sessions are stale', async () => {
    queueSelects([user], [], [], [], [{ createdAt: signupAt }]);
    getUser.mockResolvedValueOnce({
      lastSignInAt: '2026-08-04T12:00:00.000Z',
    });

    const result = await service.handleNudge({ userId: 'user_1', step: 'day_2' });

    expect(result).toEqual(
      expect.objectContaining({ skipped: false, variant: 'never_recorded' }),
    );
  });
});
