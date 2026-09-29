import { BadRequestException, ForbiddenException, HttpException } from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import { LiveCoachController } from './live-coach.controller';

describe('LiveCoachController', () => {
  const entitlement = { getEntitlement: jest.fn() };
  const redis = { isAvailable: jest.fn(), consumeFixedWindow: jest.fn() };
  const liveCoach = { judge: jest.fn() };
  const response = { setHeader: jest.fn() };
  const user = { id: 'user-1', activeOrganizationId: 'org-1' } as RequestUser;
  const controller = new LiveCoachController(
    entitlement as never,
    redis as never,
    liveCoach as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    entitlement.getEntitlement.mockResolvedValue({ gates: { canUseAI: true } });
    redis.isAvailable.mockReturnValue(true);
    redis.consumeFixedWindow.mockResolvedValue({
      allowed: true,
      count: 1,
      retryAfterSeconds: 60,
    });
    liveCoach.judge.mockResolvedValue({ offer: true, noul: 0.9, source: 'typesafe' });
  });

  it('judges after entitlement and rate limits', async () => {
    await expect(
      controller.judge(
        user,
        { meetingId: 'm1', utterance: 'Can you take pricing?' },
        response as never,
      ),
    ).resolves.toEqual({ offer: true, noul: 0.9, source: 'typesafe' });
    expect(entitlement.getEntitlement).toHaveBeenCalledWith('org-1');
    expect(liveCoach.judge).toHaveBeenCalledWith({
      meetingId: 'm1',
      utterance: 'Can you take pricing?',
      user,
      organizationId: 'org-1',
    });
  });

  it('rejects a missing utterance', async () => {
    await expect(controller.judge(user, { meetingId: 'm1' }, response as never)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(liveCoach.judge).not.toHaveBeenCalled();
  });

  it('does not judge without AI entitlement', async () => {
    entitlement.getEntitlement.mockResolvedValue({ gates: { canUseAI: false } });
    await expect(
      controller.judge(
        user,
        { meetingId: 'm1', utterance: 'Can you take pricing?' },
        response as never,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(liveCoach.judge).not.toHaveBeenCalled();
  });

  it('returns 429 when the user limit is exceeded', async () => {
    redis.consumeFixedWindow
      .mockResolvedValueOnce({ allowed: false, count: 61, retryAfterSeconds: 12 })
      .mockResolvedValueOnce({ allowed: true, count: 1, retryAfterSeconds: 60 });
    await expect(
      controller.judge(
        user,
        { meetingId: 'm1', utterance: 'Can you take pricing?' },
        response as never,
      ),
    ).rejects.toBeInstanceOf(HttpException);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '12');
    expect(liveCoach.judge).not.toHaveBeenCalled();
  });
});
