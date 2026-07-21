export interface WaitForMigrationLockOptions {
  tryAcquire: () => Promise<boolean>;
  timeoutMs: number;
  pollIntervalMs: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
  onWait?: () => void;
}

export interface MigrationLockResult {
  waited: boolean;
  attempts: number;
}

const defaultSleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

/**
 * Polls pg_try_advisory_lock instead of issuing a blocking pg_advisory_lock
 * query. A timed-out deployment can therefore close its database client and
 * exit immediately rather than leaving a pending query behind.
 */
export async function waitForMigrationLock({
  tryAcquire,
  timeoutMs,
  pollIntervalMs,
  now = Date.now,
  sleep = defaultSleep,
  onWait,
}: WaitForMigrationLockOptions): Promise<MigrationLockResult> {
  const startedAt = now();
  let attempts = 0;

  while (true) {
    attempts += 1;

    if (await tryAcquire()) {
      return { waited: attempts > 1, attempts };
    }

    if (attempts === 1) {
      onWait?.();
    }

    if (now() - startedAt >= timeoutMs) {
      throw new Error(`Migration lock timeout after ${Math.ceil(timeoutMs / 1_000)}s`);
    }

    await sleep(pollIntervalMs);
  }
}
