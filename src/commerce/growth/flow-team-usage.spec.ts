import { ForbiddenException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { flowDailyStats } from '@/database/schema';
import {
  buildTeamUsage,
  csvCell,
  csvFilename,
  csvHeader,
  csvLine,
  CSV_ROW_LIMIT,
  isOrgAdmin,
  monthStarts,
  percentChange,
  teamUsageCsvQuerySchema,
  teamUsageQuerySchema,
  teamUsageWindow,
  type TeamUsageRows,
} from './flow-team-usage';
import { FlowTeamUsageService } from './flow-team-usage.service';

const NOW = new Date('2026-03-04T12:00:00Z'); // a Wednesday
const TODAY = '2026-03-04';
const NO_ROWS: TeamUsageRows = { days: [], weeks: [], months: [], totals: undefined, apps: [], members: [] };

function fakeDb(selectResults: unknown[][]) {
  const joins: string[] = [];
  const chain = (result: unknown) => {
    const proxy: Record<string, unknown> = {};
    for (const key of ['from', 'where', 'limit', 'innerJoin', 'leftJoin', 'groupBy', 'orderBy', '$dynamic']) {
      proxy[key] = () => {
        if (key.endsWith('Join')) joins.push(key);
        return proxy;
      };
    }
    proxy.as = () => ({ userId: flowDailyStats.userId, words: sql`0`, takes: sql`0` });
    proxy.then = (resolve: (value: unknown) => unknown, reject: (e: unknown) => unknown) =>
      Promise.resolve(result).then(resolve, reject);
    return proxy;
  };
  return { select: jest.fn(() => chain(selectResults.shift() ?? [])), joins };
}

const caller = { id: 'u1', activeOrganizationId: 'org', membership: null };
const membership = (role: string) => [{ organizationId: 'org', role, slug: 'Acme Inc' }];

describe('query schemas', () => {
  it('defaults to 30 days and rejects unknown ranges', () => {
    expect(teamUsageQuerySchema.parse({})).toEqual({ range: '30d' });
    expect(teamUsageQuerySchema.parse({ range: 'all', app: ' Slack ' })).toEqual({ range: 'all', app: 'Slack' });
    expect(teamUsageQuerySchema.safeParse({ range: '1y' }).success).toBe(false);
  });

  it('selects CSV columns in the order asked, once each', () => {
    expect(teamUsageCsvQuerySchema.parse({}).columns).toEqual(['user', 'email', 'app', 'words', 'takes']);
    expect(teamUsageCsvQuerySchema.parse({ columns: 'Words, user,words' }).columns).toEqual(['words', 'user']);
    expect(teamUsageCsvQuerySchema.safeParse({ columns: 'user,password' }).success).toBe(false);
  });
});

describe('role gate', () => {
  it('lets only owners and admins in', () => {
    expect(isOrgAdmin(['owner'])).toBe(true);
    expect(isOrgAdmin(['member', 'admin'])).toBe(true);
    expect(isOrgAdmin(['member', 'pm'])).toBe(false);
    expect(isOrgAdmin([])).toBe(false);
  });
});

describe('range math', () => {
  it('ends today (UTC) and compares with the equal-length window before', () => {
    expect(teamUsageWindow('7d', TODAY)).toEqual({
      from: '2026-02-26',
      to: TODAY,
      previous: { from: '2026-02-19', to: '2026-02-25' },
    });
    expect(teamUsageWindow('30d', TODAY).from).toBe('2026-02-03');
    expect(teamUsageWindow('all', TODAY)).toEqual({ from: null, to: TODAY, previous: null });
  });

  it('computes the percent change, null without prior data', () => {
    expect(percentChange(150, 100)).toBe(50);
    expect(percentChange(1, 3)).toBe(-66.7);
    expect(percentChange(10, 0)).toBeNull();
    expect(percentChange(10, null)).toBeNull();
  });

  it('lists the months overlapping a window, across a year end', () => {
    expect(monthStarts('2025-11-15', '2026-01-02')).toEqual(['2025-11-01', '2025-12-01', '2026-01-01']);
    expect(monthStarts('2026-03-04', '2026-03-04')).toEqual(['2026-03-01']);
  });
});

describe('buildTeamUsage', () => {
  const rows: TeamUsageRows = {
    days: [
      { date: '2026-02-03', words: '100', mobileWords: '40', users: '2' },
      { date: '2026-03-02', words: 50, mobileWords: 0, users: 1 },
    ],
    weeks: [
      { weekStart: '2026-02-02', users: '2' },
      { weekStart: '2026-03-02', users: '1' },
    ],
    months: [
      { month: '2026-02-01', users: '2' },
      { month: '2026-03-01', users: '1' },
    ],
    totals: { words: '150', takes: '9', users: '2', prevWords: '100', prevUsers: '4' },
    apps: [
      { app: 'Slack', words: '120', distinct: '3' },
      { app: 'Mail', words: '30', distinct: '3' },
    ],
    members: [
      { userId: 'b', name: 'Bea', email: 'b@x', image: null, role: 'member', words: '50', takes: '2', lastActive: '2026-03-02' },
      { userId: 'a', name: 'Al', email: 'a@x', image: null, role: 'owner', words: '100', takes: '7', lastActive: '2026-02-03' },
      { userId: 'a', name: 'Al', email: 'a@x', image: null, role: 'owner', words: '100', takes: '7', lastActive: '2026-02-03' },
      { userId: 'c', name: null, email: 'c@x', image: null, role: 'admin', words: 0, takes: 0, lastActive: null },
    ],
  };

  it('buckets by ISO week and month across the whole window', () => {
    const usage = buildTeamUsage('30d', teamUsageWindow('30d', TODAY), rows);
    expect(usage).toMatchObject({ range: '30d', from: '2026-02-03', to: TODAY });
    expect(usage.wordsByWeek.map((week) => week.weekStart)).toEqual([
      '2026-02-02',
      '2026-02-09',
      '2026-02-16',
      '2026-02-23',
      '2026-03-02',
    ]);
    expect(usage.wordsByWeek[0]).toEqual({ weekStart: '2026-02-02', words: 100, desktopWords: 60, mobileWords: 40 });
    expect(usage.wordsByWeek[4]).toMatchObject({ words: 50, desktopWords: 50 });
    expect(usage.activeUsers.daily).toHaveLength(30);
    expect(usage.activeUsers.daily[0]).toEqual({ date: '2026-02-03', users: 2 });
    expect(usage.activeUsers.weekly.map((week) => week.users)).toEqual([2, 0, 0, 0, 1]);
    expect(usage.activeUsers.monthly).toEqual([
      { month: '2026-02', users: 2 },
      { month: '2026-03', users: 1 },
    ]);
  });

  it('reports totals, change, top apps with shares and members by words', () => {
    const usage = buildTeamUsage('30d', teamUsageWindow('30d', TODAY), rows);
    expect(usage.totals).toEqual({ words: 150, takes: 9, activeUsers: 2, members: 3 });
    expect(usage.change).toEqual({ words: 50, activeUsers: -50 });
    expect(usage.topApps).toEqual([
      { app: 'Slack', words: 120, share: 80 },
      { app: 'Mail', words: 30, share: 20 },
    ]);
    expect(usage.distinctApps).toBe(3);
    expect(usage.members.map((m) => [m.userId, m.words, m.takes])).toEqual([
      ['a', 100, 7],
      ['b', 50, 2],
      ['c', 0, 0],
    ]);
    expect(usage.members[0]).not.toHaveProperty('apps');
  });

  it('starts `all` at the first day with data and never reports a change', () => {
    const usage = buildTeamUsage('all', teamUsageWindow('all', TODAY), rows);
    expect(usage.from).toBe('2026-02-03');
    expect(usage.change).toEqual({ words: null, activeUsers: null });
  });

  it('is empty but well-formed with no data', () => {
    const usage = buildTeamUsage('7d', teamUsageWindow('7d', TODAY), NO_ROWS);
    expect(usage.totals).toEqual({ words: 0, takes: 0, activeUsers: 0, members: 0 });
    expect(usage.activeUsers.daily).toHaveLength(7);
    expect(usage.change).toEqual({ words: null, activeUsers: null });
    expect(usage.distinctApps).toBe(0);
  });
});

describe('CSV', () => {
  it('quotes commas, quotes and newlines', () => {
    expect(csvCell('plain')).toBe('plain');
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('two\nlines')).toBe('"two\nlines"');
    expect(csvCell(null)).toBe('');
    expect(csvCell(42)).toBe('42');
  });

  it.each(['=SUM(A1)', '+1', '-2+3', '@cmd', '\tx', '\rx', ' =1+1', '\n\t@x', '  -3'])(
    'neutralises the formula %j',
    (value) => {
      expect(csvCell(value).replace(/^"/, '').startsWith("'")).toBe(true);
    },
  );

  it('leaves ordinary text with leading spaces alone', () => {
    expect(csvCell('  Notes')).toBe('  Notes');
  });

  it('neutralises and quotes together', () => {
    expect(csvCell('=HYPERLINK("x","y")')).toBe(`"'=HYPERLINK(""x"",""y"")"`);
  });

  it('writes Date first, then only the chosen columns', () => {
    expect(csvHeader(['words', 'user'])).toBe('Date,Words,User');
    const row = { date: '2026-03-01', name: 'Al, Jr', email: 'a@x', app: '=evil', words: '12', takes: 3 };
    expect(csvLine(row, ['user', 'email', 'app', 'words', 'takes'])).toBe(`2026-03-01,"Al, Jr",a@x,'=evil,12,3`);
    expect(csvLine(row, ['takes'])).toBe('2026-03-01,3');
    expect(csvLine({ date: '2026-03-01', name: null, email: 'a@x' }, ['user'])).toBe('2026-03-01,a@x');
  });

  it('builds a safe filename', () => {
    expect(csvFilename('Acme Inc."; x', '2026-02-03', TODAY)).toBe('flow-usage-acme-inc-x-2026-02-03-2026-03-04.csv');
    expect(csvFilename('***', 'a', 'b')).toBe('flow-usage-org-a-b.csv');
  });
});

describe('FlowTeamUsageService', () => {
  it('returns an empty dashboard for users with no organization', async () => {
    const db = fakeDb([[]]);
    const usage = await new FlowTeamUsageService({ db } as never).getTeamUsage(caller, '7d', undefined, NOW);
    expect(usage).toMatchObject({ reason: 'no_org', members: [], totals: { words: 0, members: 0 } });
    expect(db.select).toHaveBeenCalledTimes(1);
  });

  it('treats a stale active org as no org', async () => {
    const db = fakeDb([[{ organizationId: 'other', role: 'owner', slug: 'o' }]]);
    const usage = await new FlowTeamUsageService({ db } as never).getTeamUsage(caller, '7d', undefined, NOW);
    expect(usage.reason).toBe('no_org');
  });

  it.each(['member', 'pm'])('refuses a %s', async (role) => {
    const service = new FlowTeamUsageService({ db: fakeDb([membership(role)]) } as never);
    await expect(service.getTeamUsage(caller, '30d', undefined, NOW)).rejects.toBeInstanceOf(ForbiddenException);
    const csv = new FlowTeamUsageService({ db: fakeDb([membership(role)]) } as never);
    await expect(csv.exportCsv(caller, '30d', ['words'], undefined, NOW)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('checks the role in the resolved org, not another one', async () => {
    const db = fakeDb([[{ organizationId: 'org', role: 'member', slug: 'a' }, { organizationId: 'b', role: 'owner', slug: 'b' }]]);
    await expect(new FlowTeamUsageService({ db } as never).getTeamUsage(caller, '7d', undefined, NOW)).rejects.toThrow(
      ForbiddenException,
    );
  });

  it('builds the dashboard for an admin', async () => {
    const db = fakeDb([
      membership('admin'),
      [{ date: '2026-03-04', words: '10', mobileWords: '0', users: '1' }],
      [{ weekStart: '2026-03-02', users: '1' }],
      [{ month: '2026-03-01', users: '1' }],
      [{ words: '10', takes: '1', users: '1', prevWords: '0', prevUsers: '0' }],
      [],
      [],
      [{ userId: 'u1', name: 'Me', email: 'me@x', image: null, role: 'admin', words: '10', takes: '1', lastActive: TODAY }],
    ]);
    const usage = await new FlowTeamUsageService({ db } as never).getTeamUsage(caller, '7d', undefined, NOW);
    expect(usage.reason).toBeUndefined();
    expect(usage.totals).toEqual({ words: 10, takes: 1, activeUsers: 1, members: 1 });
    expect(usage.members[0]).toMatchObject({ userId: 'u1', words: 10, lastActive: TODAY });
  });

  it('refuses the CSV without an organization', async () => {
    const service = new FlowTeamUsageService({ db: fakeDb([[]]) } as never);
    await expect(service.exportCsv(caller, '7d', ['words'], undefined, NOW)).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('streams the CSV oldest first and marks truncation', async () => {
    const rows = Array.from({ length: CSV_ROW_LIMIT + 1 }, () => ({ date: '2026-02-01', words: '1', takes: '1' }));
    const service = new FlowTeamUsageService({ db: fakeDb([membership('owner'), rows]) } as never);
    const csv = await service.exportCsv(caller, 'all', ['words', 'takes'], undefined, NOW);
    const text = [...csv.chunks].join('');
    const lines = text.trimEnd().split('\r\n');
    expect(csv.filename).toBe('flow-usage-acme-inc-2026-02-01-2026-03-04.csv');
    expect(csv.truncated).toBe(true);
    expect(lines[0]).toBe('Date,Words,Takes');
    expect(lines).toHaveLength(CSV_ROW_LIMIT + 2);
    expect(lines[1]).toBe('2026-02-01,1,1');
    expect(lines.at(-1)).toMatch(/^# TRUNCATED/);
  });

  it('joins users only when a user or email column is asked for', async () => {
    const plain = fakeDb([membership('owner'), []]);
    await new FlowTeamUsageService({ db: plain } as never).exportCsv(caller, '7d', ['app', 'words'], undefined, NOW);
    expect(plain.joins).toEqual(['innerJoin']); // the membership lookup only
    const people = fakeDb([membership('owner'), []]);
    await new FlowTeamUsageService({ db: people } as never).exportCsv(caller, '7d', ['email'], undefined, NOW);
    expect(people.joins).toEqual(['innerJoin', 'leftJoin']);
  });

  it('writes just the header for an org with no Flow use', async () => {
    const service = new FlowTeamUsageService({ db: fakeDb([membership('owner'), []]) } as never);
    const csv = await service.exportCsv(caller, '7d', ['user'], undefined, NOW);
    expect([...csv.chunks].join('')).toBe('Date,User\r\n');
    expect(csv.filename).toBe('flow-usage-acme-inc-2026-02-26-2026-03-04.csv');
  });

  describe("ends the window on the caller's local today", () => {
    // Monday 2026-03-09 08:00 in Tokyo is still Sunday 2026-03-08 23:00 UTC.
    const mondayMorning = new Date('2026-03-08T23:00:00Z');
    const tokyoOwner = [{ organizationId: 'org', role: 'owner', slug: 'Acme Inc', timezone: 'Asia/Tokyo' }];

    it('in the dashboard', async () => {
      const service = new FlowTeamUsageService({ db: fakeDb([tokyoOwner, [], [], [], [], [], [], []]) } as never);
      const usage = await service.getTeamUsage(caller, '7d', undefined, mondayMorning);
      expect(usage).toMatchObject({ from: '2026-03-03', to: '2026-03-09' });
    });

    it('in the CSV', async () => {
      const service = new FlowTeamUsageService({ db: fakeDb([tokyoOwner, []]) } as never);
      const csv = await service.exportCsv(caller, '7d', ['words'], undefined, mondayMorning);
      expect(csv.filename).toBe('flow-usage-acme-inc-2026-03-03-2026-03-09.csv');
    });
  });
});
