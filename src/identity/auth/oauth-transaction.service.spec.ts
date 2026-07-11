import { OAuthTransactionService } from './oauth-transaction.service';
import type { RedisService } from '@/core/redis/redis.service';

describe('OAuthTransactionService', () => {
  it('issues and atomically consumes a browser-bound transaction once', async () => {
    let stored: string | null = null;
    const redis = {
      setIfAbsent: jest.fn(async (_key: string, value: string) => {
        stored = value;
        return true;
      }),
      getDel: jest.fn(async () => {
        const value = stored;
        stored = null;
        return value;
      }),
    } as unknown as RedisService;
    const service = new OAuthTransactionService(redis);
    const issued = await service.issue('web');
    const input = {
      client: 'web',
      nonceSha256: issued.oauth_nonce_sha256,
      issuedAt: issued.state_iat,
      expiresAt: issued.state_exp,
      browserNonce: issued.browserNonce,
      requireBrowserBinding: true,
    };
    await expect(service.consume(input)).resolves.toBe(true);
    await expect(service.consume(input)).resolves.toBe(false);
  });

  it('rejects a mismatched browser nonce without consuming the transaction', async () => {
    const redis = {
      setIfAbsent: jest.fn().mockResolvedValue(true),
      getDel: jest.fn(),
    } as unknown as RedisService;
    const service = new OAuthTransactionService(redis);
    const issued = await service.issue('web');
    await expect(
      service.consume({
        client: 'web',
        nonceSha256: issued.oauth_nonce_sha256,
        issuedAt: issued.state_iat,
        expiresAt: issued.state_exp,
        browserNonce: 'attacker-cookie',
        requireBrowserBinding: true,
      }),
    ).resolves.toBe(false);
    expect(redis.getDel).not.toHaveBeenCalled();
  });

  it('fails closed when the one-time store is unavailable', async () => {
    const redis = {
      setIfAbsent: jest.fn().mockRejectedValue(new Error('redis unavailable')),
    } as unknown as RedisService;
    await expect(new OAuthTransactionService(redis).issue('web')).rejects.toThrow(
      'redis unavailable',
    );
  });
});
