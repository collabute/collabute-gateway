import { extractPgErrorCode, isUniqueViolation, PG_UNIQUE_VIOLATION } from './pg-error.util';

describe('extractPgErrorCode', () => {
  it('returns the code from a plain pg-style error', () => {
    expect(extractPgErrorCode({ code: '23505' })).toBe('23505');
  });

  it('unwraps nested .cause chains (Drizzle/pg wrapping)', () => {
    const error = { cause: { cause: { code: '23503' } } };
    expect(extractPgErrorCode(error)).toBe('23503');
  });

  it('returns undefined when no code is found anywhere in the chain', () => {
    expect(extractPgErrorCode(new Error('boom'))).toBeUndefined();
    expect(extractPgErrorCode(null)).toBeUndefined();
    expect(extractPgErrorCode(undefined)).toBeUndefined();
  });
});

describe('isUniqueViolation', () => {
  it('is true for a 23505 error code', () => {
    expect(isUniqueViolation({ code: PG_UNIQUE_VIOLATION })).toBe(true);
  });

  it('is true when the unique-violation code is nested under .cause', () => {
    expect(isUniqueViolation({ cause: { code: PG_UNIQUE_VIOLATION } })).toBe(true);
  });

  it('is false for other error codes or non-Postgres errors', () => {
    expect(isUniqueViolation({ code: '23503' })).toBe(false);
    expect(isUniqueViolation(new Error('boom'))).toBe(false);
  });
});
