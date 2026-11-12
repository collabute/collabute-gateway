import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { recordFlowWordsSchema } from './flow-activation';
import { FlowActivationService } from './flow-activation.service';
import { leaderboardPeriodSchema, flowPreferencesSchema } from './flow.controller';
import {
  addDays,
  buildInsights,
  computeStreak,
  computeWpm,
  currentWeekStartUtc,
  flowStatsIncrement,
  isoWeekStart,
  rankLeaderboard,
  resolveLeaderboardOrg,
  resolveLocalDate,
  toCount,
  todayIn,
  wpmPercentile,
  type FlowStatsRow,
} from './flow-insights';
import { FlowInsightsService } from './flow-insights.service';

const NOW = new Date('2026-03-04T12:00:00Z'); // a Wednesday

describe('recordFlowWordsSchema', () => {
  it('still accepts what old desktops send, defaulting the platform', () => {
    const parsed = recordFlowWordsSchema.parse({ words: 40, durationMs: 20_000 });
    expect(parsed).toEqual({ words: 40, durationMs: 20_000, platform: 'desktop' });
  });

  it('accepts the new per-take details', () => {
    const body = {
      words: 40,
      durationMs: 20_000,
      app: ' Slack ',
      category: 'work_message',
      fixes: 3,
      platform: 'mobile',
      localDate: '2026-03-04',
    };
    expect(recordFlowWordsSchema.parse(body)).toEqual({ ...body, app: 'Slack' });
  });

  it.each([
    ['an unknown category', { category: 'chat' }],
    ['negative fixes', { fixes: -1 }],
    ['fractional fixes', { fixes: 1.5 }],
    ['an unknown platform', { platform: 'web' }],
    ['an app name over 100 characters', { app: 'x'.repeat(101) }],
    ['a malformed date', { localDate: '2026-3-4' }],
    ['an impossible date', { localDate: '2026-02-30' }],
  ])('rejects %s', (_label, extra) => {
    expect(recordFlowWordsSchema.safeParse({ words: 10, durationMs: 1000, ...extra }).success).toBe(false);
  });

  it('drops text if a client ever sends it', () => {
    const parsed = recordFlowWordsSchema.parse({ words: 10, durationMs: 1000, text: 'secret' });
    expect(parsed).not.toHaveProperty('text');
  });
});

describe('controller query and body schemas', () => {
  it('defaults the leaderboard to this week and rejects other periods', () => {
    expect(leaderboardPeriodSchema.parse(undefined)).toBe('week');
    expect(leaderboardPeriodSchema.parse('all')).toBe('all');
    expect(leaderboardPeriodSchema.safeParse('month').success).toBe(false);
  });

  it('needs a boolean opt-out', () => {
    expect(flowPreferencesSchema.safeParse({ flowLeaderboardHidden: true }).success).toBe(true);
    expect(flowPreferencesSchema.safeParse({ flowLeaderboardHidden: 'yes' }).success).toBe(false);
  });
});

describe('dates', () => {
  it('finds the ISO week Monday, including across months and years', () => {
    expect(isoWeekStart('2026-03-04')).toBe('2026-03-02');
    expect(isoWeekStart('2026-03-02')).toBe('2026-03-02');
    expect(isoWeekStart('2026-03-08')).toBe('2026-03-02'); // Sunday
    expect(isoWeekStart('2026-01-01')).toBe('2025-12-29');
    expect(currentWeekStartUtc(new Date('2026-03-08T23:59:59Z'))).toBe('2026-03-02');
    expect(currentWeekStartUtc(new Date('2026-03-09T00:00:00Z'))).toBe('2026-03-09');
  });

  it('adds days over month ends and leap days', () => {
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it("uses the user's timezone for today, and UTC when it's missing or unknown", () => {
    const lateUtc = new Date('2026-03-04T23:30:00Z');
    expect(todayIn('Asia/Tokyo', lateUtc)).toBe('2026-03-05');
    expect(todayIn('America/Los_Angeles', new Date('2026-03-04T05:00:00Z'))).toBe('2026-03-03');
    expect(todayIn(null, lateUtc)).toBe('2026-03-04');
    expect(todayIn('Not/AZone', lateUtc)).toBe('2026-03-04');
  });

  it('accepts local dates within a day of UTC and replaces anything further out', () => {
    expect(resolveLocalDate(undefined, NOW)).toBe('2026-03-04');
    expect(resolveLocalDate('2026-03-03', NOW)).toBe('2026-03-03');
    expect(resolveLocalDate('2026-03-05', NOW)).toBe('2026-03-05');
    expect(resolveLocalDate('2026-03-01', NOW)).toBe('2026-03-04');
    expect(resolveLocalDate('2026-03-06', NOW)).toBe('2026-03-04');
  });
});

describe('flowStatsIncrement', () => {
  it('fills empty keys for old reports and counts one take', () => {
    expect(flowStatsIncrement({ durationMs: 9000, platform: 'desktop' }, 30, NOW)).toEqual({
      localDate: '2026-03-04',
      app: '',
      category: '',
      platform: 'desktop',
      words: 30,
      durationMs: 9000,
      fixes: 0,
      takes: 1,
    });
  });

  it('keys new reports by their local day, app, category and platform', () => {
    const row = flowStatsIncrement(
      { durationMs: 9000, app: 'Mail', category: 'email', fixes: 2, platform: 'mobile', localDate: '2026-03-05' },
      30,
      NOW,
    );
    expect(row).toMatchObject({ localDate: '2026-03-05', app: 'Mail', category: 'email', platform: 'mobile', fixes: 2 });
  });
});

describe('computeWpm and wpmPercentile', () => {
  it('needs 200 words and some audio time', () => {
    expect(computeWpm(199, 60_000)).toBeNull();
    expect(computeWpm(500, 0)).toBeNull();
    expect(computeWpm(300, 120_000)).toBe(150);
    expect(computeWpm(200, 90_000)).toBe(133.3);
  });

  it('needs 20 people to compare against', () => {
    expect(wpmPercentile(120, Array.from({ length: 19 }, (_, i) => i * 10))).toBeNull();
    expect(wpmPercentile(null, Array.from({ length: 50 }, (_, i) => i))).toBeNull();
  });

  it('ranks against everyone, ties counting half', () => {
    const all = Array.from({ length: 20 }, (_, i) => (i + 1) * 10); // 10..200
    expect(wpmPercentile(5, all)).toBe(0);
    expect(wpmPercentile(1000, all)).toBe(100);
    expect(wpmPercentile(100, all)).toBe(48); // 9 below, 1 equal
    expect(wpmPercentile(100, Array(20).fill(100))).toBe(50);
  });
});

describe('computeStreak', () => {
  it('counts a current streak through today', () => {
    expect(computeStreak(['2026-03-02', '2026-03-03', '2026-03-04'], '2026-03-04')).toEqual({ current: 3, longest: 3 });
  });

  it('keeps the streak alive until the end of today when yesterday had words', () => {
    expect(computeStreak(['2026-03-02', '2026-03-03'], '2026-03-04')).toEqual({ current: 2, longest: 2 });
  });

  it('breaks after a missed day and remembers the longest run', () => {
    const dates = ['2026-02-01', '2026-02-02', '2026-02-03', '2026-02-04', '2026-03-01', '2026-03-02'];
    expect(computeStreak(dates, '2026-03-04')).toEqual({ current: 0, longest: 4 });
  });

  it('runs across month ends and handles no days', () => {
    expect(computeStreak(['2026-02-27', '2026-02-28', '2026-03-01'], '2026-03-01')).toEqual({ current: 3, longest: 3 });
    expect(computeStreak([], '2026-03-04')).toEqual({ current: 0, longest: 0 });
  });
});

function row(overrides: Partial<FlowStatsRow>): FlowStatsRow {
  return {
    localDate: '2026-03-04',
    app: '',
    category: '',
    platform: 'desktop',
    words: 100,
    durationMs: 60_000,
    fixes: 0,
    takes: 1,
    ...overrides,
  };
}

describe('buildInsights', () => {
  const totals = { words: 5000, takes: 40, fixes: 12 };

  it('buckets 12 ISO weeks by platform, ending with this week', () => {
    const insights = buildInsights({
      rows: [
        row({ localDate: '2026-03-02', words: 100 }),
        row({ localDate: '2026-03-04', words: 50, platform: 'mobile' }),
        row({ localDate: '2026-03-01', words: 70 }), // Sunday: last week
        row({ localDate: '2025-12-01', words: 999 }), // older than 12 weeks
      ],
      totals,
      today: '2026-03-04',
      wpmPercentileOf: () => null,
    });
    expect(insights.weekly).toHaveLength(12);
    expect(insights.weekly[0].weekStart).toBe('2025-12-15');
    expect(insights.weekly[11]).toEqual({ weekStart: '2026-03-02', words: 150, desktopWords: 100, mobileWords: 50 });
    expect(insights.weekly[10]).toMatchObject({ weekStart: '2026-02-23', words: 70 });
    expect(insights.weekly.reduce((sum, week) => sum + week.words, 0)).toBe(220);
  });

  it('sums days with distinct apps, sorted, and computes the streak from them', () => {
    const insights = buildInsights({
      rows: [
        row({ localDate: '2026-03-04', app: 'Slack', words: 10 }),
        row({ localDate: '2026-03-04', app: 'Slack', category: 'email', words: 5 }),
        row({ localDate: '2026-03-04', app: 'Mail', words: 5 }),
        row({ localDate: '2026-03-03', app: '', words: 7 }),
        row({ localDate: '2026-03-01', words: 0 }),
      ],
      totals,
      today: '2026-03-04',
      wpmPercentileOf: () => null,
    });
    expect(insights.days).toEqual([
      { date: '2026-03-03', words: 7, apps: 0 },
      { date: '2026-03-04', words: 20, apps: 2 },
    ]);
    expect(insights.streak).toEqual({ current: 2, longest: 2 });
  });

  it('uses only the last 30 days for speed, top apps and categories', () => {
    const insights = buildInsights({
      rows: [
        row({ localDate: '2026-03-04', app: 'Slack', category: 'work_message', words: 150, durationMs: 60_000 }),
        row({ localDate: '2026-02-03', app: 'Mail', category: 'email', words: 100, durationMs: 60_000 }),
        row({ localDate: '2026-02-02', app: 'Old', category: 'code', words: 900, durationMs: 1000 }),
      ],
      totals,
      today: '2026-03-04',
      wpmPercentileOf: (wpm) => (wpm === null ? null : 77),
    });
    expect(insights.wpm).toBe(125);
    expect(insights.wpmPercentile).toBe(77);
    expect(insights.topApps).toEqual([
      { app: 'Slack', words: 150 },
      { app: 'Mail', words: 100 },
    ]);
    expect(insights.categories).toEqual([
      { category: 'work_message', words: 150 },
      { category: 'email', words: 100 },
    ]);
    expect(insights).toMatchObject({ totalWords: 5000, totalTakes: 40, totalFixes: 12 });
  });

  it('has no speed under 200 words and caps top apps at 10', () => {
    const rows = Array.from({ length: 12 }, (_, i) => row({ app: `App ${i}`, words: 10 + i }));
    const insights = buildInsights({ rows, totals, today: '2026-03-04', wpmPercentileOf: () => 1 });
    expect(insights.wpm).toBeNull();
    expect(insights.topApps).toHaveLength(10);
    expect(insights.topApps[0]).toEqual({ app: 'App 11', words: 21 });
  });
});

describe('rankLeaderboard', () => {
  const person = (userId: string, words: number, hidden = false, name: string | null = userId) => ({
    userId,
    name,
    image: null,
    words,
    hidden,
  });

  it('sorts by words with shared ranks for ties', () => {
    const { members, me } = rankLeaderboard(
      [person('c', 10), person('a', 50), person('b', 50), person('d', 5)],
      'd',
    );
    expect(members.map((m) => [m.userId, m.rank])).toEqual([
      ['a', 1],
      ['b', 1],
      ['c', 3],
      ['d', 4],
    ]);
    expect(members.find((m) => m.isMe)?.userId).toBe('d');
    expect(me).toBeNull();
  });

  it('leaves out people who opted out or have no words', () => {
    const { members, hidden } = rankLeaderboard([person('a', 50, true), person('b', 0), person('c', 3)], 'c');
    expect(members.map((m) => m.userId)).toEqual(['c']);
    expect(members[0].rank).toBe(1);
    expect(hidden).toBe(false);
  });

  it('tells a hidden caller they are hidden, unranked', () => {
    const result = rankLeaderboard([person('a', 50, true), person('b', 10)], 'a');
    expect(result.hidden).toBe(true);
    expect(result.members.map((m) => m.userId)).toEqual(['b']);
    expect(result.me).toEqual({ userId: 'a', name: 'a', image: null, words: 50, rank: null, isMe: true });
  });

  it('caps the list at 50 and adds the caller below it', () => {
    const team = Array.from({ length: 60 }, (_, i) => person(`u${String(i).padStart(2, '0')}`, 1000 - i));
    const { members, me } = rankLeaderboard(team, 'u55');
    expect(members).toHaveLength(50);
    expect(me).toMatchObject({ userId: 'u55', rank: 56, isMe: true });
  });

  it('gives a caller with no words a row without a rank', () => {
    const { me } = rankLeaderboard([person('a', 50), person('b', 0)], 'b');
    expect(me).toMatchObject({ userId: 'b', rank: null, words: 0 });
  });
});

/** Minimal drizzle stand-in: records inserts and answers selects in order. */
function fakeDb(selectResults: unknown[][] = []) {
  const inserts: { values: unknown; conflict: unknown }[] = [];
  const chain = (result: unknown) => {
    const proxy: Record<string, unknown> = {};
    for (const key of ['from', 'where', 'limit', 'innerJoin', 'leftJoin', 'groupBy', 'having', 'orderBy']) {
      proxy[key] = () => proxy;
    }
    proxy.then = (resolve: (value: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject);
    return proxy;
  };
  const db = {
    insert: jest.fn(() => ({
      values: (values: unknown) => ({
        onConflictDoUpdate: (conflict: unknown) => {
          inserts.push({ values, conflict });
          const done = Promise.resolve();
          return Object.assign(done, {
            returning: () => Promise.resolve([{ wordsTotal: 40, activatedAt: null }]),
          });
        },
      }),
    })),
    select: jest.fn(() => chain(selectResults.shift() ?? [])),
  };
  return { db, inserts };
}

describe('FlowActivationService.recordWords', () => {
  const redis = (credit: boolean) => ({ isAvailable: () => true, takeCredit: jest.fn(async () => credit) });

  it('adds a counted take to its daily row and to the lifetime total', async () => {
    const { db, inserts } = fakeDb();
    const service = new FlowActivationService({ db } as never, redis(true) as never, {} as never, {} as never);
    const result = await service.recordWords('u1', {
      words: 40,
      durationMs: 20_000,
      app: 'Slack',
      category: 'work_message',
      fixes: 2,
      platform: 'desktop',
    });
    expect(result).toEqual({ wordsTotal: 40, goal: 2000, activated: false });
    expect(inserts).toHaveLength(2);
    expect(inserts[0].values).toMatchObject({ userId: 'u1', app: 'Slack', category: 'work_message', words: 40, fixes: 2, takes: 1 });
    expect(inserts[1].values).toEqual({ userId: 'u1', wordsTotal: 40 });
  });

  it('writes nothing for a take without a transcription credit', async () => {
    const { db, inserts } = fakeDb([[]]);
    const service = new FlowActivationService({ db } as never, redis(false) as never, {} as never, {} as never);
    await service.recordWords('u1', { words: 40, durationMs: 20_000, platform: 'desktop' });
    expect(inserts).toHaveLength(0);
  });

  it('still counts the lifetime total when the daily row fails', async () => {
    const { db, inserts } = fakeDb();
    let calls = 0;
    const insert = db.insert.getMockImplementation()!;
    db.insert.mockImplementation(() => {
      calls += 1;
      if (calls === 1) throw Object.assign(new Error('boom'), { code: '42P01' });
      return insert();
    });
    const service = new FlowActivationService({ db } as never, redis(true) as never, {} as never, {} as never);
    const result = await service.recordWords('u1', { words: 40, durationMs: 20_000, platform: 'desktop' });
    expect(result.wordsTotal).toBe(40);
    expect(inserts).toHaveLength(1);
  });
});

describe('resolveLeaderboardOrg', () => {
  it('uses the active org only while the caller is still a member', () => {
    expect(resolveLeaderboardOrg('org-a', 'org-b', ['org-a', 'org-b'])).toBe('org-a');
    expect(resolveLeaderboardOrg('stale', 'org-b', ['org-b'])).toBe('org-b');
    expect(resolveLeaderboardOrg(null, 'org-b', ['org-b'])).toBe('org-b');
    expect(resolveLeaderboardOrg('stale', 'gone', ['org-c'])).toBeNull();
    expect(resolveLeaderboardOrg(null, null, [])).toBeNull();
  });
});

describe('toCount', () => {
  it('reads bigint strings and never returns NaN or negatives', () => {
    expect(toCount('3000000000')).toBe(3_000_000_000);
    expect(toCount(null)).toBe(0);
    expect(toCount('nope')).toBe(0);
    expect(toCount(-5)).toBe(0);
    expect(toCount('99999999999999999999')).toBe(Number.MAX_SAFE_INTEGER);
  });
});

describe('FlowInsightsService speeds cache', () => {
  const speedRows = Array.from({ length: 3 }, () => ({ words: '600', durationMs: 240_000 }));

  it('shares one in-flight query between concurrent callers', async () => {
    const { db } = fakeDb([speedRows]);
    const service = new FlowInsightsService({ db } as never) as unknown as {
      recentSpeeds: (now: Date) => Promise<number[]>;
    };
    const [a, b] = await Promise.all([service.recentSpeeds(NOW), service.recentSpeeds(NOW)]);
    expect(a).toEqual([150, 150, 150]);
    expect(b).toBe(a);
    expect(db.select).toHaveBeenCalledTimes(1);
    await service.recentSpeeds(new Date(NOW.getTime() + 11 * 60 * 1000));
    expect(db.select).toHaveBeenCalledTimes(2);
  });

  it('forgets a failed query so the next call retries', async () => {
    const { db } = fakeDb([speedRows]);
    db.select.mockImplementationOnce(() => {
      throw new Error('db down');
    });
    const service = new FlowInsightsService({ db } as never) as unknown as {
      recentSpeeds: (now: Date) => Promise<number[]>;
    };
    await expect(service.recentSpeeds(NOW)).rejects.toThrow('db down');
    await expect(service.recentSpeeds(NOW)).resolves.toEqual([150, 150, 150]);
  });
});

describe('FlowInsightsService.getLeaderboard', () => {
  it('treats a stale active org with no membership as no org', async () => {
    const { db } = fakeDb([[{ organizationId: 'other' }], []]);
    const service = new FlowInsightsService({ db } as never);
    const board = await service.getLeaderboard(
      { id: 'u1', activeOrganizationId: 'stale', membership: null },
      'all',
      NOW,
    );
    expect(board).toMatchObject({ members: [], reason: 'no_org', hidden: false });
  });

  it('returns an empty board for users with no organization', async () => {
    const { db } = fakeDb([[], [{ hidden: true }]]);
    const service = new FlowInsightsService({ db } as never);
    const board = await service.getLeaderboard({ id: 'u1', activeOrganizationId: null, membership: null }, 'week', NOW);
    expect(board).toEqual({
      period: 'week',
      periodStart: '2026-03-02T00:00:00.000Z',
      members: [],
      me: null,
      hidden: true,
      reason: 'no_org',
    });
  });

  it('ranks the org once per user, even with duplicate memberships', async () => {
    const { db } = fakeDb([
      [{ organizationId: 'org' }],
      [
        { userId: 'a', name: 'A', image: null, hidden: false, words: '30' },
        { userId: 'a', name: 'A', image: null, hidden: false, words: '30' },
        { userId: 'b', name: 'B', image: null, hidden: false, words: 90 },
      ],
    ]);
    const service = new FlowInsightsService({ db } as never);
    const board = await service.getLeaderboard({ id: 'a', activeOrganizationId: 'org', membership: null }, 'all', NOW);
    expect(board.periodStart).toBeNull();
    expect(board.members.map((m) => [m.userId, m.words, m.rank, m.isMe])).toEqual([
      ['b', 90, 1, false],
      ['a', 30, 2, true],
    ]);
  });

  it("starts the week on the caller's local Monday, not Monday UTC", async () => {
    // Sunday 2026-03-01 17:00 in Los Angeles is already Monday 2026-03-02 01:00 UTC.
    const sundayEvening = new Date('2026-03-02T01:00:00Z');
    const { db } = fakeDb([
      [{ organizationId: 'org', timezone: 'America/Los_Angeles' }],
      [{ userId: 'a', name: 'A', image: null, hidden: false, words: '12' }],
    ]);
    const service = new FlowInsightsService({ db } as never);
    const caller = { id: 'a', activeOrganizationId: 'org', membership: null };
    const board = await service.getLeaderboard(caller, 'week', sundayEvening);
    expect(board.periodStart).toBe('2026-02-23T00:00:00.000Z');
    const fields = (db.select.mock.calls[1] as unknown[])[0] as { words: SQL };
    // localDate >= this cutoff, so Sunday 2026-03-01 counts for this week.
    expect(new PgDialect().sqlToQuery(fields.words).params).toEqual(['2026-02-23']);
  });
});
