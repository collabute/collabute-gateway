import { z } from 'zod';
import { addDays, isoWeekStart, toCount } from './flow-insights';

export const TEAM_USAGE_RANGES = { '7d': 7, '30d': 30, '90d': 90, all: null } as const;
export type TeamUsageRange = keyof typeof TEAM_USAGE_RANGES;
export const CSV_COLUMNS = ['user', 'email', 'app', 'words', 'takes'] as const;
export type CsvColumn = (typeof CSV_COLUMNS)[number];
export const CSV_ROW_LIMIT = 100_000;
const TOP_APPS = 10;
const ADMIN_ROLES = new Set(['owner', 'admin']);

export const teamUsageQuerySchema = z.object({
  range: z.enum(['7d', '30d', '90d', 'all']).default('30d'),
  app: z.string().trim().min(1).max(100).optional(),
});

export const teamUsageCsvQuerySchema = teamUsageQuerySchema.extend({
  columns: z
    .string()
    .optional()
    .transform((value, ctx) => {
      if (!value?.trim()) return [...CSV_COLUMNS];
      const columns = [...new Set(value.split(',').map((column) => column.trim().toLowerCase()))];
      const unknown = columns.filter((column) => !(CSV_COLUMNS as readonly string[]).includes(column));
      if (unknown.length) {
        ctx.addIssue({ code: 'custom', message: `Unknown columns: ${unknown.join(', ')}` });
        return z.NEVER;
      }
      return columns as CsvColumn[];
    }),
});

export interface TeamUsageWindow {
  /** Inclusive UTC dates; `from` is null for `all` until the data says where it starts. */
  from: string | null;
  to: string;
  /** The equal-length window just before `from`; null for `all`. */
  previous: { from: string; to: string } | null;
}

export interface TeamUsageMember {
  userId: string;
  name: string | null;
  email: string;
  image: string | null;
  role: string;
  words: number;
  takes: number;
  lastActive: string | null;
}

export interface TeamUsage {
  range: TeamUsageRange;
  from: string;
  to: string;
  totals: { words: number; takes: number; activeUsers: number; members: number };
  change: { words: number | null; activeUsers: number | null };
  wordsByWeek: { weekStart: string; words: number; desktopWords: number; mobileWords: number }[];
  activeUsers: {
    daily: { date: string; users: number }[];
    weekly: { weekStart: string; users: number }[];
    monthly: { month: string; users: number }[];
  };
  topApps: { app: string; words: number; share: number }[];
  distinctApps: number;
  members: TeamUsageMember[];
  reason?: 'no_org';
}

type Count = string | number | null;

export interface TeamUsageRows {
  days: { date: string; words: Count; mobileWords: Count; users: Count }[];
  weeks: { weekStart: string; users: Count }[];
  months: { month: string; users: Count }[];
  totals: { words: Count; takes: Count; users: Count; prevWords: Count; prevUsers: Count } | undefined;
  apps: { app: string; words: Count; distinct: Count }[];
  members: (Omit<TeamUsageMember, 'words' | 'takes'> & { words: Count; takes: Count })[];
}

export function isOrgAdmin(roles: readonly string[]): boolean {
  return roles.some((role) => ADMIN_ROLES.has(role));
}

export function teamUsageWindow(range: TeamUsageRange, today: string): TeamUsageWindow {
  const days = TEAM_USAGE_RANGES[range];
  if (days === null) return { from: null, to: today, previous: null };
  const from = addDays(today, -(days - 1));
  return { from, to: today, previous: { from: addDays(from, -days), to: addDays(from, -1) } };
}

/** Percent change vs the previous period (one decimal); null without prior data. */
export function percentChange(current: number, previous: number | null): number | null {
  if (previous === null || previous <= 0) return null;
  return Math.round(((current - previous) / previous) * 1000) / 10;
}

/** First day of each month that overlaps [from, to]. */
export function monthStarts(from: string, to: string): string[] {
  const months: string[] = [];
  let [y, m] = from.split('-').map(Number);
  for (let month = `${from.slice(0, 7)}-01`; month <= to; ) {
    months.push(month);
    [y, m] = m === 12 ? [y + 1, 1] : [y, m + 1];
    month = `${y}-${String(m).padStart(2, '0')}-01`;
  }
  return months;
}

function eachDate(from: string, to: string, step: number): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, step)) dates.push(date);
  return dates;
}

function sortMembers(members: TeamUsageMember[]): TeamUsageMember[] {
  return members.sort(
    (a, b) =>
      b.words - a.words ||
      b.takes - a.takes ||
      (a.name ?? a.email).localeCompare(b.name ?? b.email) ||
      a.userId.localeCompare(b.userId),
  );
}

/** Fills the series with zero buckets for the whole window and shapes the response. */
export function buildTeamUsage(range: TeamUsageRange, window: TeamUsageWindow, rows: TeamUsageRows): TeamUsage {
  const from = window.from ?? rows.days.map((day) => day.date).sort()[0] ?? window.to;
  const to = window.to;
  const inRange = <T>(key: string, value: T) => (key >= from && key <= to ? value : undefined);

  const byDay = new Map(rows.days.map((day) => [day.date, day]));
  const weekStarts = eachDate(isoWeekStart(from), to, 7);
  const wordsByWeek = weekStarts.map((weekStart) => ({ weekStart, words: 0, desktopWords: 0, mobileWords: 0 }));
  const week = new Map(wordsByWeek.map((bucket) => [bucket.weekStart, bucket]));
  for (const day of rows.days) {
    const bucket = inRange(day.date, week.get(isoWeekStart(day.date)));
    if (!bucket) continue;
    const words = toCount(day.words);
    const mobile = Math.min(words, toCount(day.mobileWords));
    bucket.words += words;
    bucket.mobileWords += mobile;
    bucket.desktopWords += words - mobile;
  }
  const weekUsers = new Map(rows.weeks.map((row) => [row.weekStart, toCount(row.users)]));
  const monthUsers = new Map(rows.months.map((row) => [row.month, toCount(row.users)]));

  const words = toCount(rows.totals?.words);
  const activeUsers = toCount(rows.totals?.users);
  const previous = window.previous !== null;
  const members = sortMembers(
    [...new Map(rows.members.map((row) => [row.userId, row])).values()].map((row) => ({
      ...row,
      words: toCount(row.words),
      takes: toCount(row.takes),
    })),
  );

  return {
    range,
    from,
    to,
    totals: { words, takes: toCount(rows.totals?.takes), activeUsers, members: members.length },
    change: {
      words: percentChange(words, previous ? toCount(rows.totals?.prevWords) : null),
      activeUsers: percentChange(activeUsers, previous ? toCount(rows.totals?.prevUsers) : null),
    },
    wordsByWeek,
    activeUsers: {
      daily: eachDate(from, to, 1).map((date) => ({ date, users: toCount(byDay.get(date)?.users) })),
      weekly: weekStarts.map((weekStart) => ({ weekStart, users: weekUsers.get(weekStart) ?? 0 })),
      monthly: monthStarts(from, to).map((month) => ({ month: month.slice(0, 7), users: monthUsers.get(month) ?? 0 })),
    },
    topApps: rows.apps.slice(0, TOP_APPS).map((row) => {
      const appWords = toCount(row.words);
      return { app: row.app, words: appWords, share: words > 0 ? Math.round((appWords / words) * 1000) / 10 : 0 };
    }),
    distinctApps: toCount(rows.apps[0]?.distinct),
    members,
  };
}

export function emptyTeamUsage(range: TeamUsageRange, window: TeamUsageWindow): TeamUsage {
  const empty = buildTeamUsage(range, window, { days: [], weeks: [], months: [], totals: undefined, apps: [], members: [] });
  return { ...empty, reason: 'no_org' };
}

const CSV_HEADERS: Record<CsvColumn, string> = {
  user: 'User',
  email: 'Email',
  app: 'App',
  words: 'Words',
  takes: 'Takes',
};

/**
 * One CSV cell: text starting with = + - @ (also after leading whitespace) or with tab/CR is
 * prefixed with ' so spreadsheets don't run it.
 */
export function csvCell(value: string | number | null | undefined): string {
  if (value === null || value === undefined) return '';
  let text = String(value);
  if (typeof value === 'string' && /^(\s*[=+\-@]|[\t\r])/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

export interface CsvUsageRow {
  date: string;
  name?: string | null;
  email?: string | null;
  app?: string | null;
  words?: Count;
  takes?: Count;
}

export function csvHeader(columns: readonly CsvColumn[]): string {
  return ['Date', ...columns.map((column) => CSV_HEADERS[column])].map(csvCell).join(',');
}

export function csvLine(row: CsvUsageRow, columns: readonly CsvColumn[]): string {
  const value = (column: CsvColumn) => {
    switch (column) {
      case 'user':
        return row.name || row.email;
      case 'email':
        return row.email;
      case 'app':
        return row.app;
      case 'words':
        return toCount(row.words);
      case 'takes':
        return toCount(row.takes);
    }
  };
  return [row.date, ...columns.map(value)].map(csvCell).join(',');
}

/** A `#` comment line after the last row; never a data row. */
export const CSV_TRUNCATED_MARKER = `# TRUNCATED: only the first ${CSV_ROW_LIMIT} rows; export a shorter range`;

export function csvFilename(org: string, from: string, to: string): string {
  const slug = org.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'org';
  return `flow-usage-${slug}-${from}-${to}.csv`;
}
