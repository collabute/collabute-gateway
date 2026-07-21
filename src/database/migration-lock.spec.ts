import { waitForMigrationLock } from '../../scripts/migration-lock';

describe('waitForMigrationLock', () => {
  it('polls without leaving a blocking lock query behind', async () => {
    const attempts = [false, false, true];
    const sleep = jest.fn(async () => undefined);

    await expect(
      waitForMigrationLock({
        tryAcquire: async () => attempts.shift() ?? false,
        timeoutMs: 10_000,
        pollIntervalMs: 1_000,
        now: (() => {
          let now = 0;
          return () => (now += 1_000);
        })(),
        sleep,
      }),
    ).resolves.toEqual({ waited: true, attempts: 3 });

    expect(sleep).toHaveBeenCalledTimes(2);
  });

  it('throws after the bounded wait without starting an uncancellable query', async () => {
    const sleep = jest.fn(async () => undefined);

    await expect(
      waitForMigrationLock({
        tryAcquire: async () => false,
        timeoutMs: 2_000,
        pollIntervalMs: 1_000,
        now: (() => {
          let now = 0;
          return () => (now += 1_000);
        })(),
        sleep,
      }),
    ).rejects.toThrow('Migration lock timeout after 2s');

    expect(sleep).toHaveBeenCalledTimes(1);
  });
});
