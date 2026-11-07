import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import { McpVoiceTokenController } from './mcp-voice-token.controller';

describe('McpVoiceTokenController', () => {
  const entitlement = { getEntitlement: jest.fn() };
  const redis = { isAvailable: jest.fn(), consumeFixedWindow: jest.fn() };
  const mint = { mint: jest.fn() };
  const response = { setHeader: jest.fn() };
  const controller = new McpVoiceTokenController(
    entitlement as never,
    redis as never,
    mint as never,
  );
  const request = (scopes: string[]) =>
    ({
      mcpAuth: { tokenId: 't-1', userId: 'user-1', organizationId: 'org-1', scopes },
    }) as never;

  beforeEach(() => {
    jest.clearAllMocks();
    entitlement.getEntitlement.mockResolvedValue({ gates: { canUseAI: true } });
    redis.isAvailable.mockReturnValue(true);
    redis.consumeFixedWindow.mockResolvedValue({ allowed: true, count: 1, retryAfterSeconds: 600 });
    mint.mint.mockResolvedValue({ token: 'vcst_x', url: 'wss://example.test', model: 'm' });
  });

  it('mints for a token granted voice:transcribe, against the same limits', async () => {
    await expect(
      controller.create(request(['voice:transcribe']), response as never),
    ).resolves.toEqual({ token: 'vcst_x', url: 'wss://example.test', model: 'm' });
    expect(entitlement.getEntitlement).toHaveBeenCalledWith('org-1');
    expect(redis.consumeFixedWindow).toHaveBeenCalledTimes(2);
    expect(response.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
  });

  it('refuses a token without voice:transcribe', async () => {
    expect(() => controller.create(request(['memory:read']), response as never)).toThrow(
      ForbiddenException,
    );
    expect(mint.mint).not.toHaveBeenCalled();
  });

  it('refuses a request the MCP guard did not authenticate', () => {
    expect(() => controller.create({} as never, response as never)).toThrow(UnauthorizedException);
    expect(mint.mint).not.toHaveBeenCalled();
  });

  it('does not mint without AI entitlement', async () => {
    entitlement.getEntitlement.mockResolvedValue({ gates: { canUseAI: false } });
    await expect(
      controller.create(request(['voice:transcribe']), response as never),
    ).rejects.toBeInstanceOf(ForbiddenException);
    expect(mint.mint).not.toHaveBeenCalled();
  });
});
