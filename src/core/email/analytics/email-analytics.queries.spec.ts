import { PgDialect } from 'drizzle-orm/pg-core';
import {
  emailListConditions,
  escapeLike,
  fillDailySeries,
  resolveRange,
  withRates,
} from './email-analytics.queries';

const day = (iso: string) => new Date(`${iso}T00:00:00.000Z`);
const render = (condition: ReturnType<typeof emailListConditions>) => new PgDialect().sqlToQuery(condition);

describe('resolveRange', () => {
  const now = new Date('2026-11-17T15:30:00.000Z');

  it('defaults to the last 30 days including today', () => {
    expect(resolveRange(undefined, undefined, now)).toEqual({ from: day('2026-10-19'), to: day('2026-11-18') });
  });

  it('treats both ends as whole UTC days, the end inclusive', () => {
    expect(resolveRange('2026-11-01', '2026-11-03', now)).toEqual({ from: day('2026-11-01'), to: day('2026-11-04') });
  });

  it('caps the range at a year and repairs an inverted one', () => {
    expect(resolveRange('2020-01-01', '2026-11-17', now).from).toEqual(day('2025-11-16'));
    expect(resolveRange('2026-11-10', '2026-11-01', now)).toEqual({ from: day('2026-11-01'), to: day('2026-11-02') });
  });

  it('ignores dates it cannot read', () => {
    expect(resolveRange('soon', 'later', now)).toEqual(resolveRange(undefined, undefined, now));
  });
});

describe('withRates', () => {
  it('measures opens and clicks against delivered and failures against sent', () => {
    expect(
      withRates({ sent: 10, delivered: 8, opened: 4, clicked: 2, bounced: 1, complained: 1, failed: 0 }),
    ).toMatchObject({ deliveryRate: 0.8, openRate: 0.5, clickRate: 0.25, bounceRate: 0.1, complaintRate: 0.1 });
  });

  it('reports zero rather than NaN with nothing sent', () => {
    expect(
      withRates({ sent: 0, delivered: 0, opened: 0, clicked: 0, bounced: 0, complained: 0, failed: 0 }),
    ).toMatchObject({ deliveryRate: 0, openRate: 0, clickRate: 0, bounceRate: 0, complaintRate: 0 });
  });
});

describe('fillDailySeries', () => {
  it('returns every day in the range, zero-filled', () => {
    const series = fillDailySeries({ from: day('2026-11-01'), to: day('2026-11-04') }, [
      { day: '2026-11-02', sent: 3, delivered: 3, opened: 1, clicked: 0, bounced: 0, complained: 0, failed: 0 },
    ]);
    expect(series.map((entry) => [entry.date, entry.sent, entry.opened])).toEqual([
      ['2026-11-01', 0, 0],
      ['2026-11-02', 3, 1],
      ['2026-11-03', 0, 0],
    ]);
  });
});

describe('escapeLike', () => {
  it('escapes LIKE wildcards and backslashes', () => {
    expect(escapeLike('50%_off\\now')).toBe('50\\%\\_off\\\\now');
  });
});

describe('emailListConditions', () => {
  const range = { from: day('2026-11-01'), to: day('2026-11-08') };

  it('always bounds the send time', () => {
    const query = render(emailListConditions({ range }));
    expect(query.sql).toBe('("email_messages"."sent_at" >= $1 and "email_messages"."sent_at" < $2)');
    expect(query.params).toEqual([range.from.toISOString(), range.to.toISOString()]);
  });

  it('filters by status, template, exact recipient and a literal search', () => {
    const query = render(
      emailListConditions({
        range,
        status: 'bounced',
        template: 'digest',
        recipient: ' Ada@Example.com ',
        search: '50%_Off',
      }),
    );
    expect(query.sql).toContain('"email_messages"."status" = $3');
    expect(query.sql).toContain('"email_messages"."template" = $4');
    expect(query.sql).toContain(
      '$5 = ANY("email_messages"."to_addresses" || "email_messages"."cc_addresses" || "email_messages"."bcc_addresses")',
    );
    expect(query.sql).toContain('ILIKE $6');
    expect(query.sql).toContain('"email_messages"."subject" ILIKE $7');
    expect(query.params.slice(2)).toEqual([
      'bounced',
      'digest',
      'ada@example.com',
      '%50\\%\\_off%',
      '%50\\%\\_off%',
    ]);
  });
});
