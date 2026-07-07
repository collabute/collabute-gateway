// Common Postgres SQLSTATE error codes referenced across services. See
// https://www.postgresql.org/docs/current/errcodes-appendix.html
export const PG_UNIQUE_VIOLATION = '23505';
export const PG_FOREIGN_KEY_VIOLATION = '23503';

/**
 * Extracts the Postgres SQLSTATE error code from an error thrown by the
 * driver, walking `.cause` to unwrap wrapping done by Drizzle/pg-pool.
 * Returns undefined when no code is found (e.g. a non-Postgres error).
 */
export function extractPgErrorCode(error: unknown): string | undefined {
  let current: unknown = error;
  while (current) {
    const err = current as { code?: string; cause?: unknown };
    if (typeof err?.code === 'string') return err.code;
    current = err?.cause;
  }
  return undefined;
}

/** Whether `error` is a Postgres unique-constraint violation (23505). */
export function isUniqueViolation(error: unknown): boolean {
  return extractPgErrorCode(error) === PG_UNIQUE_VIOLATION;
}
