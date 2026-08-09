import { computeNextRunAt } from './schedule-next-run';

describe('computeNextRunAt', () => {
  it('returns future once runAt', () => {
    const runAt = new Date(Date.now() + 60_000).toISOString();
    const next = computeNextRunAt({ type: 'once', runAt }, 'UTC');
    expect(next?.toISOString()).toBe(runAt);
  });

  it('returns null for past once runAt', () => {
    const runAt = new Date(Date.now() - 60_000).toISOString();
    const next = computeNextRunAt({ type: 'once', runAt }, 'UTC');
    expect(next).toBeNull();
  });

  it('finds next cron minute', () => {
    const from = new Date('2026-08-10T08:59:00.000Z');
    const next = computeNextRunAt({ type: 'cron', expression: '0 9 * * 1' }, 'UTC', from);
    expect(next).not.toBeNull();
    expect(next!.getUTCDay()).toBe(1);
    expect(next!.getUTCHours()).toBe(9);
    expect(next!.getUTCMinutes()).toBe(0);
  });
});
