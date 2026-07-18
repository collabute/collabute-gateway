import { shouldRunOAuthHealthCheck } from './oauth-health-check-window';

describe('shouldRunOAuthHealthCheck', () => {
  it('returns true at the top of an interval-aligned hour, within the first 15 minutes', () => {
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T06:05:00Z'), 6)).toBe(true);
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T00:00:00Z'), 6)).toBe(true);
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T12:14:59Z'), 6)).toBe(true);
  });

  it('returns false outside the first 15 minutes of an interval-aligned hour', () => {
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T06:15:00Z'), 6)).toBe(false);
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T06:45:00Z'), 6)).toBe(false);
  });

  it('returns false on a non-interval-aligned hour', () => {
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T07:05:00Z'), 6)).toBe(false);
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T01:00:00Z'), 6)).toBe(false);
  });

  it('returns false for a non-positive interval', () => {
    expect(shouldRunOAuthHealthCheck(new Date('2026-07-06T00:05:00Z'), 0)).toBe(false);
  });
});
