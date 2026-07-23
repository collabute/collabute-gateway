const TRANSIENT_CONNECTION_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENETDOWN',
  'ENETUNREACH',
  'EPIPE',
  'ETIMEDOUT',
]);

const defaultSleep = (milliseconds: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, milliseconds));

function isTransientConnectionError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;

  const code = 'code' in error && typeof error.code === 'string' ? error.code : null;
  if (code && TRANSIENT_CONNECTION_CODES.has(code)) return true;

  if (
    'errors' in error &&
    Array.isArray(error.errors) &&
    error.errors.some(isTransientConnectionError)
  ) {
    return true;
  }

  return /\b(?:ECONNREFUSED|ECONNRESET|ENETDOWN|ENETUNREACH|EPIPE|ETIMEDOUT)\b/.test(error.message);
}

interface RetryTransientConnectionOptions {
  maxAttempts: number;
  initialDelayMs: number;
  sleep?: (milliseconds: number) => Promise<void>;
  onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

export async function retryTransientConnection<T>(
  operation: () => Promise<T>,
  { maxAttempts, initialDelayMs, sleep = defaultSleep, onRetry }: RetryTransientConnectionOptions,
): Promise<T> {
  let attempt = 1;

  while (true) {
    try {
      return await operation();
    } catch (error) {
      if (attempt >= maxAttempts || !isTransientConnectionError(error)) {
        throw error;
      }

      const delayMs = initialDelayMs * 2 ** (attempt - 1);
      onRetry?.(error, attempt, delayMs);
      await sleep(delayMs);
      attempt += 1;
    }
  }
}
