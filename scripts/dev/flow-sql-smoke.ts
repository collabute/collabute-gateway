/**
 * Real-Postgres smoke test for the Flow insights, leaderboard and team-usage SQL: seeds a
 * local database and checks every endpoint against a plain-JS recount of the seeded rows.
 * Not part of CI. Run it in a throwaway sandbox: `bash scripts/dev/flow-sql-smoke.sh`.
 * Refuses any DATABASE_URL other than a 127.0.0.1/localhost database named flowtest, and
 * truncates the tables it seeds.
 */
import assert from 'node:assert/strict';
import { ForbiddenException } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { initializeDatabase, getPool } from '@/database/pool';
import type { DrizzleService } from '@/database/drizzle.service';
import { flowActivation, flowDailyStats, member, organization, user } from '@/database/schema';
import { FlowActivationService } from '@/commerce/growth/flow-activation.service';
import { FlowInsightsService } from '@/commerce/growth/flow-insights.service';
import { FlowTeamUsageService } from '@/commerce/growth/flow-team-usage.service';
import { addDays, isoWeekStart } from '@/commerce/growth/flow-insights';
import { CSV_COLUMNS, teamUsageWindow, type CsvColumn, type TeamUsageRange } from '@/commerce/growth/flow-team-usage';

const url = process.env.DATABASE_URL ?? '';
const { host, database } = (() => {
  try {
    const parsed = new URL(url);
    return { host: parsed.hostname, database: decodeURIComponent(parsed.pathname.replace(/^\//, '')) };
  } catch {
    return { host: '', database: '' };
  }
})();
if (!['127.0.0.1', 'localhost'].includes(host) || database !== 'flowtest') {
  console.error(
    `Refusing to run: DATABASE_URL must be a local Postgres database named "flowtest" (got host "${host}", database "${database}")`,
  );
  process.exit(1);
}

const NOW = new Date('2026-03-18T12:00:00.000Z'); // Wednesday
const TODAY = '2026-03-18';
const ORG_A = 'org_a';
const ORG_B = 'org_b';
const APPS = ['Slack', 'VS Code', '=HYPERLINK("x")', 'Notes, "beta"', '', 'Mail'];
const CATEGORIES = ['work_message', 'code', 'email', 'document', ''];

let checks = 0;
function check(label: string, fn: () => void) {
  fn();
  checks++;
  console.log(`  ok  ${label}`);
}
async function rejects(label: string, promise: Promise<unknown>, code: string) {
  try {
    await promise;
  } catch (error) {
    assert.ok(error instanceof ForbiddenException, `${label}: expected ForbiddenException, got ${String(error)}`);
    assert.equal((error.getResponse() as { code?: string }).code, code, label);
    checks++;
    console.log(`  ok  ${label}`);
    return;
  }
  assert.fail(`${label}: expected a rejection`);
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

type StatRow = {
  userId: string;
  localDate: string;
  app: string;
  category: string;
  platform: 'desktop' | 'mobile';
  words: number;
  durationMs: number;
  fixes: number;
  takes: number;
};

async function main() {
  const { db } = initializeDatabase(url);
  const drizzle = { db } as unknown as DrizzleService;
  const pool = getPool();

  await db.execute(sql`truncate table ${flowDailyStats}, ${flowActivation}, ${member}, ${organization}, ${user} cascade`);

  // ---- seed ---------------------------------------------------------------
  const people = [
    { id: 'u_owner', name: 'Olive Owner', email: 'olive@a.test', timezone: 'Pacific/Auckland' },
    { id: 'u_admin', name: 'Adam, "Admin"', email: 'adam@a.test', timezone: 'America/Los_Angeles' },
    { id: 'u_member', name: 'Mia Member', email: 'mia@a.test', timezone: null },
    { id: 'u_hidden', name: 'Hal Hidden', email: '=hal@a.test', timezone: 'UTC' },
    { id: 'u_idle', name: null, email: 'idle@a.test', timezone: null },
    { id: 'u_rec', name: 'Rex Recorder', email: 'rex@a.test', timezone: 'UTC' },
    { id: 'u_other', name: 'Otto Other', email: 'otto@b.test', timezone: 'UTC' },
    { id: 'u_noorg', name: 'Nora Noorg', email: 'nora@none.test', timezone: 'UTC' },
    ...Array.from({ length: 22 }, (_, i) => ({ id: `u_fill${i}`, name: `Filler ${i}`, email: `fill${i}@b.test`, timezone: 'UTC' })),
  ];
  await db.insert(user).values(people);
  await db.insert(organization).values([
    { id: ORG_A, name: 'Acme', slug: 'Acme Corp!' },
    { id: ORG_B, name: 'Beta', slug: 'beta' },
  ]);
  const memberships: { userId: string; organizationId: string; role: string }[] = [
    { userId: 'u_owner', organizationId: ORG_A, role: 'owner' },
    { userId: 'u_owner', organizationId: ORG_B, role: 'member' },
    { userId: 'u_admin', organizationId: ORG_A, role: 'admin' },
    { userId: 'u_member', organizationId: ORG_A, role: 'member' },
    { userId: 'u_member', organizationId: ORG_A, role: 'member' }, // duplicate membership row
    { userId: 'u_hidden', organizationId: ORG_A, role: 'member' },
    { userId: 'u_idle', organizationId: ORG_A, role: 'member' },
    { userId: 'u_rec', organizationId: ORG_A, role: 'member' },
    { userId: 'u_other', organizationId: ORG_B, role: 'owner' },
    ...Array.from({ length: 22 }, (_, i) => ({ userId: `u_fill${i}`, organizationId: ORG_B, role: 'member' })),
  ];
  await db.insert(member).values(memberships.map((row, i) => ({ id: `m_${i}`, ...row })));

  const rand = rng(42);
  const seeded = new Map<string, StatRow>();
  const statUsers = ['u_owner', 'u_admin', 'u_member', 'u_hidden', 'u_other', ...Array.from({ length: 22 }, (_, i) => `u_fill${i}`)];
  for (const userId of statUsers) {
    const filler = userId.startsWith('u_fill');
    // 130 days back through tomorrow (a timezone ahead of UTC can report tomorrow).
    for (let back = -1; back < (filler ? 30 : 130); back++) {
      if (rand() < 0.35) continue;
      const localDate = addDays(TODAY, -back);
      const takesToday = 1 + Math.floor(rand() * 3);
      for (let t = 0; t < takesToday; t++) {
        const app = APPS[Math.floor(rand() * APPS.length)];
        const category = CATEGORIES[Math.floor(rand() * CATEGORIES.length)];
        const platform = rand() < 0.25 ? 'mobile' : 'desktop';
        const key = [userId, localDate, app, category, platform].join('|');
        const words = 20 + Math.floor(rand() * 400);
        const durationMs = Math.round((words / (90 + rand() * 120)) * 60_000);
        const prev = seeded.get(key);
        const fixes = Math.floor(rand() * 3);
        if (prev) {
          prev.words += words;
          prev.durationMs += durationMs;
          prev.fixes += fixes;
          prev.takes += 1;
        } else seeded.set(key, { userId, localDate, app, category, platform, words, durationMs, fixes, takes: 1 });
      }
    }
  }
  const seedRows = [...seeded.values()];
  for (let i = 0; i < seedRows.length; i += 1000) await db.insert(flowDailyStats).values(seedRows.slice(i, i + 1000));

  const wordsOf = (userId: string) => seedRows.filter((row) => row.userId === userId).reduce((sum, row) => sum + row.words, 0);
  // Lifetime totals: admin and member tie on purpose; owner's lifetime predates (exceeds) daily stats.
  await db.insert(flowActivation).values([
    { userId: 'u_owner', wordsTotal: wordsOf('u_owner') + 5_000 },
    { userId: 'u_admin', wordsTotal: 7_777 },
    { userId: 'u_member', wordsTotal: 7_777 },
    { userId: 'u_hidden', wordsTotal: 99_999, leaderboardHidden: true },
    { userId: 'u_other', wordsTotal: 123_456 },
  ]);
  console.log(`seeded ${people.length} users, ${seedRows.length} flow_daily_stats rows`);

  // ---- recordWords: concurrent duplicate reports ---------------------------
  console.log('recordWords');
  let referrals = 0;
  let bounties = 0;
  const activation = new FlowActivationService(
    drizzle,
    { isAvailable: () => true, takeCredit: async () => true } as never,
    { activateReferral: async () => void referrals++ } as never,
    { recordActivationBounty: async () => void bounties++ } as never,
  );
  const take = { words: 120, durationMs: 60_000, app: 'Slack', category: 'work_message' as const, platform: 'desktop' as const, fixes: 1, localDate: '2026-03-17' };
  const results = await Promise.all(Array.from({ length: 20 }, () => activation.recordWords('u_rec', take)));
  const [recRow] = await db.select().from(flowDailyStats).where(sql`${flowDailyStats.userId} = 'u_rec'`);
  check('20 concurrent takes land in one daily row', () => {
    assert.equal(recRow.takes, 20);
    assert.equal(recRow.words, 2_400);
    assert.equal(recRow.durationMs, 1_200_000);
    assert.equal(recRow.fixes, 20);
  });
  const progress = await activation.getProgress('u_rec');
  check('lifetime total and single activation', () => {
    assert.deepEqual(progress, { wordsTotal: 2_400, goal: 2_000, activated: true });
    assert.equal(Math.max(...results.map((r) => r.wordsTotal)), 2_400);
    assert.equal(referrals, 1);
    assert.equal(bounties, 1);
  });
  await activation.recordWords('u_rec', { words: 50, durationMs: 20_000, platform: 'mobile' } as never);
  const allRows: StatRow[] = (await db.select().from(flowDailyStats)).map(({ updatedAt: _u, ...row }) => row as StatRow);
  check('take without details defaults app/category to empty, platform mobile honoured', () => {
    assert.ok(allRows.some((row) => row.userId === 'u_rec' && row.app === '' && row.category === '' && row.platform === 'mobile' && row.words === 50));
  });

  // ---- insights ------------------------------------------------------------
  console.log('insights');
  const insights = new FlowInsightsService(drizzle);
  const ownerInsights = await insights.getInsights('u_owner', NOW);
  const ownerRows = allRows.filter((row) => row.userId === 'u_owner');
  check('insights totals (lifetime beats daily sum)', () => {
    assert.equal(ownerInsights.totalWords, wordsOf('u_owner') + 5_000);
    assert.equal(ownerInsights.totalTakes, ownerRows.reduce((s, r) => s + r.takes, 0));
    assert.equal(ownerInsights.totalFixes, ownerRows.reduce((s, r) => s + r.fixes, 0));
  });
  check('insights weekly buckets match recount', () => {
    assert.equal(ownerInsights.weekly.length, 12);
    for (const week of ownerInsights.weekly) {
      const rows = ownerRows.filter((r) => isoWeekStart(r.localDate) === week.weekStart);
      assert.equal(week.words, rows.reduce((s, r) => s + r.words, 0), week.weekStart);
      assert.equal(week.mobileWords, rows.filter((r) => r.platform === 'mobile').reduce((s, r) => s + r.words, 0));
    }
  });
  check('insights wpm + percentile (≥20 users with ≥200 words)', () => {
    assert.ok(typeof ownerInsights.wpm === 'number' && ownerInsights.wpm > 50, `wpm ${ownerInsights.wpm}`);
    assert.ok(typeof ownerInsights.wpmPercentile === 'number', `percentile ${ownerInsights.wpmPercentile}`);
    assert.ok(ownerInsights.topApps.length > 0 && ownerInsights.categories.length > 0);
  });
  const empty = await insights.getInsights('u_idle', NOW);
  check('insights for a user without data', () => {
    assert.equal(empty.totalWords, 0);
    assert.equal(empty.wpm, null);
    assert.deepEqual(empty.days, []);
  });

  // ---- leaderboard ---------------------------------------------------------
  console.log('leaderboard');
  const orgAMembers = [...new Set(memberships.filter((m) => m.organizationId === ORG_A).map((m) => m.userId))];
  const weekStart = isoWeekStart(TODAY);
  const ownerCaller = { id: 'u_owner', activeOrganizationId: ORG_A, membership: null } as never;
  const week = await insights.getLeaderboard(ownerCaller, 'week', NOW);
  const expectedWeek = orgAMembers
    .filter((id) => id !== 'u_hidden')
    .map((id) => ({ id, words: allRows.filter((r) => r.userId === id && r.localDate >= weekStart).reduce((s, r) => s + r.words, 0) }))
    .filter((e) => e.words > 0)
    .sort((a, b) => b.words - a.words);
  check('week board: sums since Monday, hidden excluded, no dup member', () => {
    assert.equal(week.periodStart, `${weekStart}T00:00:00.000Z`);
    assert.deepEqual(week.members.map((m) => [m.userId, m.words]), expectedWeek.map((e) => [e.id, e.words]));
    assert.equal(new Set(week.members.map((m) => m.userId)).size, week.members.length);
    assert.ok(!week.members.some((m) => m.userId === 'u_hidden'));
  });
  const all = await insights.getLeaderboard({ id: 'u_member', activeOrganizationId: 'org_gone', membership: { organizationId: ORG_A } } as never, 'all', NOW);
  check('all-time board: stale active org falls back, ties share a rank', () => {
    const admin = all.members.find((m) => m.userId === 'u_admin');
    const mia = all.members.find((m) => m.userId === 'u_member');
    assert.ok(admin && mia);
    assert.equal(admin.rank, mia.rank);
    assert.equal(all.members[0].userId, 'u_owner');
    assert.ok(!all.members.some((m) => m.userId === 'u_hidden' || m.userId === 'u_other'));
    assert.equal(all.me, null);
    assert.ok(mia.isMe);
  });
  const hiddenBoard = await insights.getLeaderboard({ id: 'u_hidden', activeOrganizationId: ORG_A, membership: null } as never, 'all', NOW);
  check('hidden caller sees board, unranked me', () => {
    assert.equal(hiddenBoard.hidden, true);
    assert.equal(hiddenBoard.me?.rank, null);
    assert.equal(hiddenBoard.me?.userId, 'u_hidden');
  });
  const noOrg = await insights.getLeaderboard({ id: 'u_noorg', activeOrganizationId: ORG_A, membership: null } as never, 'week', NOW);
  check('no_org board', () => {
    assert.equal(noOrg.reason, 'no_org');
    assert.deepEqual(noOrg.members, []);
  });

  // ---- preferences ---------------------------------------------------------
  console.log('preferences');
  const before = await insights.getPreferences('u_noorg');
  await insights.setPreferences('u_noorg', true);
  const after = await insights.getPreferences('u_noorg');
  check('preferences default false, patch without an activation row', () => {
    assert.deepEqual(before, { flowLeaderboardHidden: false });
    assert.deepEqual(after, { flowLeaderboardHidden: true });
  });
  await insights.setPreferences('u_admin', true);
  const [adminActivation] = await db.select().from(flowActivation).where(sql`${flowActivation.userId} = 'u_admin'`);
  check('patch inserts and updates without touching words', () => {
    assert.equal(adminActivation.leaderboardHidden, true);
    assert.equal(adminActivation.wordsTotal, 7_777);
  });
  await insights.setPreferences('u_admin', false);

  // ---- team usage ----------------------------------------------------------
  console.log('team usage');
  const teamUsage = new FlowTeamUsageService(drizzle);
  const orgRows = allRows.filter((row) => orgAMembers.includes(row.userId));
  const sum = (rows: StatRow[], key: 'words' | 'takes') => rows.reduce((s, r) => s + r[key], 0);
  const distinctUsers = (rows: StatRow[]) => new Set(rows.map((r) => r.userId)).size;
  const pct = (cur: number, prev: number) => (prev > 0 ? Math.round(((cur - prev) / prev) * 1000) / 10 : null);

  for (const range of ['7d', '30d', '90d', 'all'] as TeamUsageRange[]) {
    for (const app of [undefined, 'Slack']) {
      const usage = await teamUsage.getTeamUsage(ownerCaller, range, app, NOW);
      const window = teamUsageWindow(range, TODAY);
      const scoped = orgRows.filter((r) => (app ? r.app === app : true) && r.localDate <= TODAY);
      const from = window.from ?? scoped.map((r) => r.localDate).sort()[0];
      const cur = scoped.filter((r) => r.localDate >= from);
      const prev = window.previous ? scoped.filter((r) => r.localDate >= window.previous!.from && r.localDate <= window.previous!.to) : [];
      const label = `${range}${app ? ` app=${app}` : ''}`;
      check(`team usage ${label}: totals and change`, () => {
        assert.equal(usage.from, from);
        assert.equal(usage.to, TODAY);
        assert.equal(usage.totals.words, sum(cur, 'words'));
        assert.equal(usage.totals.takes, sum(cur, 'takes'));
        assert.equal(usage.totals.activeUsers, distinctUsers(cur));
        assert.equal(usage.totals.members, orgAMembers.length);
        assert.equal(usage.change.words, window.previous ? pct(sum(cur, 'words'), sum(prev, 'words')) : null);
        assert.equal(usage.change.activeUsers, window.previous ? pct(distinctUsers(cur), distinctUsers(prev)) : null);
      });
      check(`team usage ${label}: series`, () => {
        for (const w of usage.wordsByWeek) {
          const rows = cur.filter((r) => isoWeekStart(r.localDate) === w.weekStart);
          assert.equal(w.words, sum(rows, 'words'), `week ${w.weekStart}`);
          assert.equal(w.mobileWords, sum(rows.filter((r) => r.platform === 'mobile'), 'words'));
        }
        assert.equal(usage.wordsByWeek.reduce((s, w) => s + w.words, 0), sum(cur, 'words'));
        for (const d of usage.activeUsers.daily) assert.equal(d.users, distinctUsers(cur.filter((r) => r.localDate === d.date)), d.date);
        for (const w of usage.activeUsers.weekly)
          assert.equal(w.users, distinctUsers(cur.filter((r) => isoWeekStart(r.localDate) === w.weekStart)), `wk ${w.weekStart}`);
        for (const m of usage.activeUsers.monthly)
          assert.equal(m.users, distinctUsers(cur.filter((r) => r.localDate.slice(0, 7) === m.month)), `mo ${m.month}`);
      });
      check(`team usage ${label}: apps and members`, () => {
        const byApp = new Map<string, number>();
        for (const r of cur) if (r.app) byApp.set(r.app, (byApp.get(r.app) ?? 0) + r.words);
        const top = [...byApp].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 10);
        assert.deepEqual(usage.topApps.map((a) => [a.app, a.words]), top);
        assert.equal(usage.distinctApps, byApp.size);
        assert.equal(new Set(usage.members.map((m) => m.userId)).size, orgAMembers.length);
        for (const m of usage.members) {
          const mine = cur.filter((r) => r.userId === m.userId);
          assert.equal(m.words, sum(mine, 'words'), m.userId);
          assert.equal(m.takes, sum(mine, 'takes'), m.userId);
          const last = allRows.filter((r) => r.userId === m.userId).map((r) => r.localDate).sort().at(-1) ?? null;
          assert.equal(m.lastActive, last, `lastActive ${m.userId}`);
        }
        assert.equal(usage.members.find((m) => m.userId === 'u_member')?.role, 'member');
      });
    }
  }
  const adminUsage = await teamUsage.getTeamUsage({ id: 'u_admin', activeOrganizationId: ORG_A, membership: null } as never, '7d', undefined, NOW);
  check('admin can read team usage', () => assert.equal(adminUsage.totals.members, orgAMembers.length));
  const noOrgUsage = await teamUsage.getTeamUsage({ id: 'u_noorg', activeOrganizationId: null, membership: null } as never, '30d', undefined, NOW);
  check('no_org team usage is empty', () => {
    assert.equal(noOrgUsage.reason, 'no_org');
    assert.equal(noOrgUsage.activeUsers.daily.length, 30);
  });
  await rejects('member gets 403', teamUsage.getTeamUsage({ id: 'u_member', activeOrganizationId: ORG_A, membership: null } as never, '30d', undefined, NOW), 'FLOW_TEAM_USAGE_FORBIDDEN');
  await rejects('plain member of the active org (owner elsewhere) gets 403', teamUsage.getTeamUsage({ id: 'u_owner', activeOrganizationId: ORG_B, membership: null } as never, '30d', undefined, NOW), 'FLOW_TEAM_USAGE_FORBIDDEN');

  // ---- CSV -----------------------------------------------------------------
  console.log('csv');
  const variants: { columns: CsvColumn[]; app?: string; range: TeamUsageRange }[] = [
    { columns: [...CSV_COLUMNS], range: '30d' },
    { columns: ['words'], range: '7d' },
    { columns: ['app', 'takes'], range: '90d' },
    { columns: ['email'], range: 'all' },
    { columns: ['user', 'words'], range: '30d', app: '=HYPERLINK("x")' },
  ];
  let sample = '';
  for (const variant of variants) {
    const csv = await teamUsage.exportCsv(ownerCaller, variant.range, variant.columns, variant.app, NOW);
    const text = [...csv.chunks].join('');
    const lines = text.trimEnd().split('\r\n');
    const window = teamUsageWindow(variant.range, TODAY);
    const scoped = orgRows.filter((r) => (variant.app ? r.app === variant.app : true) && r.localDate <= TODAY && (!window.from || r.localDate >= window.from));
    const byUser = variant.columns.includes('user') || variant.columns.includes('email');
    const byApp = variant.columns.includes('app');
    const groups = new Map<string, { words: number; takes: number }>();
    for (const r of scoped) {
      const key = [r.localDate, byUser ? r.userId : '', byApp ? r.app : ''].join('|');
      const g = groups.get(key) ?? { words: 0, takes: 0 };
      g.words += r.words;
      g.takes += r.takes;
      groups.set(key, g);
    }
    const label = `csv ${variant.range} [${variant.columns.join(',')}]${variant.app ? ` app=${variant.app}` : ''}`;
    check(label, () => {
      assert.equal(lines[0], ['Date', ...variant.columns.map((c) => ({ user: 'User', email: 'Email', app: 'App', words: 'Words', takes: 'Takes' })[c])].join(','));
      assert.equal(lines.length - 1, groups.size);
      assert.equal(csv.truncated, false);
      const from = window.from ?? scoped.map((r) => r.localDate).sort()[0];
      assert.equal(csv.filename, `flow-usage-acme-corp-${from}-${TODAY}.csv`);
      const dates = lines.slice(1).map((line) => line.slice(0, 10));
      assert.deepEqual(dates, [...dates].sort());
      if (variant.columns.includes('words')) {
        const idx = variant.columns.indexOf('words') + 1;
        // Words never contain commas, so the last numeric field is safe to read from the end when it's last.
        if (idx === variant.columns.length) {
          const total = lines.slice(1).reduce((s, line) => s + Number(line.split(',').at(-1)), 0);
          assert.equal(total, sum(scoped, 'words'));
        }
      }
    });
    if (variant.columns.length === CSV_COLUMNS.length) {
      check('csv escaping: quotes, commas, formula prefix', () => {
        assert.ok(text.includes(`"'=HYPERLINK(""x"")"`), 'formula app escaped');
        assert.ok(text.includes(`"Notes, ""beta"""`), 'comma app quoted');
        assert.ok(text.includes(`"Adam, ""Admin"""`), 'name quoted');
        assert.ok(text.includes(`'=hal@a.test`), 'formula email prefixed');
        assert.ok(!text.includes('otto@b.test'), 'other org excluded');
      });
      sample = lines.slice(0, 4).join('\n');
    }
  }
  await rejects('csv without org is 403', teamUsage.exportCsv({ id: 'u_noorg', activeOrganizationId: null, membership: null } as never, '30d', ['words'], undefined, NOW), 'FLOW_NO_ORG');
  await rejects('csv as member is 403', teamUsage.exportCsv({ id: 'u_member', activeOrganizationId: ORG_A, membership: null } as never, '30d', ['words'], undefined, NOW), 'FLOW_TEAM_USAGE_FORBIDDEN');

  console.log(`\ncsv sample:\n${sample}`);
  console.log(`\nFLOW SQL SMOKE PASSED: ${checks} checks`);
  await pool.end();
}

main().catch(async (error) => {
  console.error('FLOW SQL SMOKE FAILED');
  console.error(error);
  try {
    await getPool().end();
  } catch {
    // pool may not exist
  }
  process.exit(1);
});
