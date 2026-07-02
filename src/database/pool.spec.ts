// pool.ts imports the full schema barrel (ESM deps jest can't parse); the
// config factory under test never touches it.
jest.mock('./schema', () => ({}));

import { createDatabasePoolConfig } from './pool';

describe('createDatabasePoolConfig', () => {
  const originalPoolMax = process.env.DATABASE_POOL_MAX;

  afterEach(() => {
    if (originalPoolMax === undefined) {
      delete process.env.DATABASE_POOL_MAX;
    } else {
      process.env.DATABASE_POOL_MAX = originalPoolMax;
    }
  });

  it('defaults to 20 connections and a 3s connection timeout', () => {
    delete process.env.DATABASE_POOL_MAX;
    const config = createDatabasePoolConfig('postgresql://test');
    expect(config.max).toBe(20);
    expect(config.connectionTimeoutMillis).toBe(3_000);
  });

  it('honors DATABASE_POOL_MAX when set', () => {
    process.env.DATABASE_POOL_MAX = '40';
    expect(createDatabasePoolConfig('postgresql://test').max).toBe(40);
  });

  it('falls back to the default on invalid DATABASE_POOL_MAX', () => {
    process.env.DATABASE_POOL_MAX = 'not-a-number';
    expect(createDatabasePoolConfig('postgresql://test').max).toBe(20);
    process.env.DATABASE_POOL_MAX = '-3';
    expect(createDatabasePoolConfig('postgresql://test').max).toBe(20);
  });
});
