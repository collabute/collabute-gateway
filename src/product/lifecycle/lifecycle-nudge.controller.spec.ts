import { HttpException } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@/core/config/config.service';
import { LifecycleNudgeController } from './lifecycle-nudge.controller';
import { LifecycleNudgeService } from './lifecycle-nudge.service';

describe('LifecycleNudgeController', () => {
  const handleNudge = jest.fn();
  const getConfig = jest.fn();
  let controller: LifecycleNudgeController;

  beforeEach(async () => {
    jest.clearAllMocks();
    getConfig.mockImplementation((key: string) =>
      key === 'POSTHOG_LIFECYCLE_WEBHOOK_SECRET' ? 'lifecycle-secret-16' : undefined,
    );
    handleNudge.mockResolvedValue({
      accepted: true,
      skipped: false,
      userId: 'user_1',
      variant: 'never_recorded',
      step: 'day_2',
    });

    const module: TestingModule = await Test.createTestingModule({
      controllers: [LifecycleNudgeController],
      providers: [
        { provide: ConfigService, useValue: { get: getConfig } },
        { provide: LifecycleNudgeService, useValue: { handleNudge } },
      ],
    }).compile();

    controller = module.get(LifecycleNudgeController);
  });

  it('rejects requests when the webhook secret is not configured', async () => {
    getConfig.mockReturnValue(undefined);
    await expect(controller.handleWebhook('lifecycle-secret-16', { email: 'ada@example.com' })).rejects.toBeInstanceOf(
      HttpException,
    );
    expect(handleNudge).not.toHaveBeenCalled();
  });

  it('rejects requests with a mismatched secret', async () => {
    await expect(controller.handleWebhook('wrong-secret-value', { email: 'ada@example.com' })).rejects.toBeInstanceOf(
      HttpException,
    );
    expect(handleNudge).not.toHaveBeenCalled();
  });

  it('maps a flat payload through to the service', async () => {
    const result = await controller.handleWebhook('lifecycle-secret-16', {
      email: 'ada@example.com',
      userId: 'user_1',
      step: 'day_2',
    });

    expect(handleNudge).toHaveBeenCalledWith({
      email: 'ada@example.com',
      userId: 'user_1',
      distinctId: undefined,
      step: 'day_2',
    });
    expect(result).toEqual(
      expect.objectContaining({ accepted: true, skipped: false, userId: 'user_1' }),
    );
  });

  it('reads identity from a nested PostHog person payload', async () => {
    await controller.handleWebhook('lifecycle-secret-16', {
      person: {
        distinct_id: 'user_1',
        properties: { email: 'ada@example.com' },
      },
    });

    expect(handleNudge).toHaveBeenCalledWith({
      email: 'ada@example.com',
      userId: undefined,
      distinctId: 'user_1',
      step: 'day_2',
    });
  });
});
