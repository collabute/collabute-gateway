import { ForbiddenException, HttpException, ServiceUnavailableException } from '@nestjs/common';
import type { RequestUser } from '@/identity/session/types';
import { VoiceTokenController } from './voice-token.controller';

describe('VoiceTokenController', () => {
  const entitlement = { getEntitlement: jest.fn(), getUserEntitlement: jest.fn() };
  const redis = { isAvailable: jest.fn(), consumeFixedWindow: jest.fn() };
  const mint = { mint: jest.fn() };
  const response = { setHeader: jest.fn() };
  const user = { id: 'user-1', activeOrganizationId: 'org-1' } as RequestUser;
  const controller = new VoiceTokenController(entitlement as never, redis as never, mint as never);

  beforeEach(() => {
    jest.clearAllMocks();
    entitlement.getEntitlement.mockResolvedValue({ gates: { canUseAI: true } });
    redis.isAvailable.mockReturnValue(true);
    redis.consumeFixedWindow.mockResolvedValue({
      allowed: true,
      count: 1,
      retryAfterSeconds: 600,
    });
    mint.mint.mockResolvedValue({ token: 'token', url: 'wss://example.test' });
  });

  it('checks entitlement and both distributed limits before minting', async () => {
    await expect(controller.create(user, response as never)).resolves.toEqual({
      token: 'token',
      url: 'wss://example.test',
    });
    expect(entitlement.getEntitlement).toHaveBeenCalledWith('org-1');
    expect(redis.consumeFixedWindow).toHaveBeenCalledTimes(2);
    expect(mint.mint).toHaveBeenCalledTimes(1);
  });

  it('does not mint without AI entitlement', async () => {
    entitlement.getEntitlement.mockResolvedValue({ gates: { canUseAI: false } });
    await expect(controller.create(user, response as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(mint.mint).not.toHaveBeenCalled();
  });

  it('returns 429 and Retry-After when either limit is exceeded', async () => {
    redis.consumeFixedWindow
      .mockResolvedValueOnce({ allowed: false, count: 11, retryAfterSeconds: 91 })
      .mockResolvedValueOnce({ allowed: true, count: 1, retryAfterSeconds: 3600 });
    await expect(controller.create(user, response as never)).rejects.toBeInstanceOf(HttpException);
    expect(response.setHeader).toHaveBeenCalledWith('Retry-After', '91');
    expect(mint.mint).not.toHaveBeenCalled();
  });

  it('rejects a user without a workspace on the old billing model', async () => {
    const noOrg = { id: 'user-1', activeOrganizationId: null } as unknown as RequestUser;
    await expect(controller.create(noOrg, response as never)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
    expect(mint.mint).not.toHaveBeenCalled();
  });

  it('mints for a user without a workspace on personal plans, with only the user limit', async () => {
    const previous = process.env.BILLING_V2;
    process.env.BILLING_V2 = '1';
    entitlement.getUserEntitlement.mockResolvedValue({
      tier: 'free',
      gates: { canDictate: true },
      obvee: { includedSeconds: 0, usedSeconds: 0, creditSeconds: 0 },
    });
    const noOrg = { id: 'user-1', activeOrganizationId: null } as unknown as RequestUser;
    try {
      await expect(controller.create(noOrg, response as never)).resolves.toMatchObject({
        token: 'token',
      });
    } finally {
      if (previous === undefined) delete process.env.BILLING_V2;
      else process.env.BILLING_V2 = previous;
    }
    expect(entitlement.getUserEntitlement).toHaveBeenCalledWith('user-1');
    expect(redis.consumeFixedWindow).toHaveBeenCalledTimes(1);
    expect(mint.mint).toHaveBeenCalledTimes(1);
  });

  it('fails closed in production when Redis is unavailable', async () => {
    const previous = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    redis.isAvailable.mockReturnValue(false);
    try {
      await expect(controller.create(user, response as never)).rejects.toBeInstanceOf(
        ServiceUnavailableException,
      );
    } finally {
      process.env.NODE_ENV = previous;
    }
    expect(mint.mint).not.toHaveBeenCalled();
  });
});
