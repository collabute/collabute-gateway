import { TokenEncryptionService } from '@/core/common/services/token-encryption.service';
import { OAuthTokenBackfillService } from './oauth-token-backfill.service';

describe('OAuthTokenBackfillService', () => {
  const encryption = new TokenEncryptionService({
    get: () => '0123456789abcdef0123456789abcdef',
  } as never);

  const setup = (rowsPerTable: Array<Array<Record<string, string | null>>>) => {
    const tables = [...rowsPerTable];
    const sets: Array<Record<string, string>> = [];
    const db = {
      select: jest.fn(() => ({ from: jest.fn(async () => tables.shift() ?? []) })),
      update: jest.fn(() => ({
        set: jest.fn((values: Record<string, string>) => {
          sets.push(values);
          return { where: jest.fn(() => ({ returning: jest.fn(async () => [{ id: 'x' }]) })) };
        }),
      })),
    };
    const service = new OAuthTokenBackfillService({ db } as never, encryption);
    return { service, db, sets };
  };

  it('encrypts plaintext access and refresh tokens', async () => {
    const { service, sets } = setup([
      [{ id: 'g1', accessToken: 'ya29.plain', refreshToken: '1//plain' }],
      [],
      [],
    ]);

    await expect(service.run()).resolves.toBe(1);

    expect(sets).toHaveLength(1);
    expect(encryption.decrypt(sets[0].accessToken)).toBe('ya29.plain');
    expect(encryption.decrypt(sets[0].refreshToken)).toBe('1//plain');
  });

  it('skips rows that are already encrypted and leaves null refresh tokens alone', async () => {
    const { service, sets } = setup([
      [
        {
          id: 'g1',
          accessToken: encryption.encrypt('a'),
          refreshToken: encryption.encrypt('r'),
        },
      ],
      [],
      [{ id: 'f1', accessToken: 'plain-feedback-token', refreshToken: null }],
    ]);

    await expect(service.run()).resolves.toBe(1);

    expect(sets).toHaveLength(1);
    expect(Object.keys(sets[0])).toEqual(['accessToken']);
    expect(encryption.decrypt(sets[0].accessToken)).toBe('plain-feedback-token');
  });
});
