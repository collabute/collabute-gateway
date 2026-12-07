import { BadRequestException, ForbiddenException, HttpException } from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import { LiveMomentsController } from './live-moments.controller';

describe('LiveMomentsController', () => {
  const entitlement = { getEntitlement: jest.fn() };
  const redis = { isAvailable: jest.fn(), consumeFixedWindow: jest.fn() };
  const liveMoments = { detect: jest.fn() };
  const response = { setHeader: jest.fn() };
  const user = { id: 'user-1', activeOrganizationId: 'org-1' } as RequestUser;
  const controller = new LiveMomentsController(
    entitlement as never,
    redis as never,
    liveMoments as never,
  );
  const body = {
    meetingId: 'm1',
    mode: 'moments',
    lines: [{ speaker: ' Sara ', isUser: false, text: ' I will send the quote by Friday. ' }],
  };

  beforeEach(() => {
    jest.clearAllMocks();
    entitlement.getEntitlement.mockResolvedValue({ gates: { canUseAI: true } });
    redis.isAvailable.mockReturnValue(true);
    redis.consumeFixedWindow.mockResolvedValue({
      allowed: true,
      count: 1,
      retryAfterSeconds: 60,
    });
    liveMoments.detect.mockResolvedValue({ moments: [], recap: [] });
  });

  it('detects after entitlement and rate limits, with parsed defaults', async () => {
    await expect(controller.detect(user, body, response as never)).resolves.toEqual({
      moments: [],
      recap: [],
    });
    expect(entitlement.getEntitlement).toHaveBeenCalledWith('org-1');
    expect(redis.consumeFixedWindow).toHaveBeenCalledWith(
      expect.stringMatching(/^live-moments:user:[0-9a-f]{64}$/),
      20,
      60,
    );
    expect(redis.consumeFixedWindow).toHaveBeenCalledWith(
      expect.stringMatching(/^live-moments:organization:[0-9a-f]{64}$/),
      600,
      60,
    );
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(liveMoments.detect).toHaveBeenCalledWith({
      meetingId: 'm1',
      mode: 'moments',
      lines: [{ speaker: 'Sara', isUser: false, text: 'I will send the quote by Friday.' }],
      newFrom: 0,
      alreadyShown: [],
      user,
      organizationId: 'org-1',
    });
  });

  it('rejects an invalid body', async () => {
    await expect(
      controller.detect(user, { ...body, mode: 'summary' }, response as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(liveMoments.detect).not.toHaveBeenCalled();
  });

  it('does not detect without AI entitlement', async () => {
    entitlement.getEntitlement.mockResolvedValue({ gates: { canUseAI: false } });
    await expect(controller.detect(user, body, response as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(liveMoments.detect).not.toHaveBeenCalled();
  });

  it('returns 429 with Retry-After when a limit is exceeded', async () => {
    redis.consumeFixedWindow
      .mockResolvedValueOnce({ allowed: true, count: 1, retryAfterSeconds: 60 })
      .mockResolvedValueOnce({ allowed: false, count: 601, retryAfterSeconds: 9 });
    const error = await controller.detect(user, body, response as never).catch((e) => e);
    expect(error).toBeInstanceOf(HttpException);
    expect((error as HttpException).getStatus()).toBe(429);
    expect((error as HttpException).getResponse()).toMatchObject({
      code: 'LIVE_MOMENTS_RATE_LIMITED',
    });
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '9');
    expect(liveMoments.detect).not.toHaveBeenCalled();
  });
});
