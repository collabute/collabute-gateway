import { z } from 'zod';

export const FLOW_CATEGORIES = [
  'personal_message',
  'work_message',
  'email',
  'ai_prompt',
  'document',
  'code',
  'other',
] as const;
export type FlowCategory = (typeof FLOW_CATEGORIES)[number];
export type FlowPlatform = 'desktop' | 'mobile';

/** Below this many words in the last 30 days, a speed is noise. */
export const WPM_MIN_WORDS = 200;
/** A percentile needs at least this many people to compare against. */
export const PERCENTILE_MIN_USERS = 20;
export const LEADERBOARD_LIMIT = 50;
const WEEKS = 12;
const DAYS = 371;
const RECENT_DAYS = 30;
const DAY_MS = 86_400_000;

const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Optional fields newer desktops send with each take. Old desktops send only words and durationMs. */
export const flowTakeDetailsSchema = z.object({
  app: z.string().trim().max(100).optional(),
  category: z.enum(FLOW_CATEGORIES).optional(),
  fixes: z.number().int().min(0).max(20_000).optional(),
  platform: z.enum(['desktop', 'mobile']).default('desktop'),
  localDate: z
    .string()
    .regex(LOCAL_DATE)
    .refine((value) => parseDate(value) !== null, 'Invalid date')
    .optional(),
});

export interface FlowStatsRow {
  localDate: string;
  app: string;
  category: string;
  platform: FlowPlatform;
  words: number;
  durationMs: number;
  fixes: number;
  takes: number;
}

export interface FlowInsights {
  totalWords: number;
  totalTakes: number;
  totalFixes: number;
  wpm: number | null;
  wpmPercentile: number | null;
  weekly: { weekStart: string; words: number; desktopWords: number; mobileWords: number }[];
  days: { date: string; words: number; apps: number }[];
  streak: { current: number; longest: number };
  topApps: { app: string; words: number }[];
  categories: { category: string; words: number }[];
}

export interface LeaderboardCandidate {
  userId: string;
  name: string | null;
  image: string | null;
  words: number;
}

export interface LeaderboardEntry extends LeaderboardCandidate {
  rank: number | null;
  isMe: boolean;
}

function parseDate(value: string): number | null {
  const [y, m, d] = value.split('-').map(Number);
  const ms = Date.UTC(y, m - 1, d);
  return new Date(ms).toISOString().slice(0, 10) === value ? ms : null;
}

export function utcDate(at: Date): string {
  return at.toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return utcDate(new Date((parseDate(date) ?? 0) + days * DAY_MS));
}

/** Monday of the ISO week containing `date`. */
export function isoWeekStart(date: string): string {
  const day = new Date(parseDate(date) ?? 0).getUTCDay();
  return addDays(date, -((day + 6) % 7));
}

/** Today's date in an IANA timezone; UTC when the zone is missing or unknown. */
export function todayIn(timezone: string | null | undefined, now: Date): string {
  if (!timezone) return utcDate(now);
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return utcDate(now);
  }
}

/**
 * The day a take counts for. Every timezone is within a day of UTC, so a date
 * further out is a wrong clock or a forged backfill: it counts for today (UTC).
 */
export function resolveLocalDate(localDate: string | undefined, now: Date): string {
  const today = utcDate(now);
  if (!localDate) return today;
  return localDate >= addDays(today, -1) && localDate <= addDays(today, 1) ? localDate : today;
}

/** The daily-stats row one counted take adds to (summed into any existing row with the same key). */
export function flowStatsIncrement(
  input: z.infer<typeof flowTakeDetailsSchema> & { durationMs: number },
  words: number,
  now: Date,
): FlowStatsRow {
  return {
    localDate: resolveLocalDate(input.localDate, now),
    app: input.app ?? '',
    category: input.category ?? '',
    platform: input.platform ?? 'desktop',
    words,
    durationMs: input.durationMs,
    fixes: input.fixes ?? 0,
    takes: 1,
  };
}

/** Monday 00:00 UTC of the current ISO week. */
export function currentWeekStartUtc(now: Date): string {
  return isoWeekStart(utcDate(now));
}

/** Words per speaking minute, or null below WPM_MIN_WORDS (or with no audio time). */
export function computeWpm(words: number, durationMs: number): number | null {
  if (words < WPM_MIN_WORDS || durationMs <= 0) return null;
  return Math.round((words / (durationMs / 60_000)) * 10) / 10;
}

/** Share of people slower than `mine` (ties count half), 0-100. Null with too few people. */
export function wpmPercentile(mine: number | null, all: readonly number[]): number | null {
  if (mine === null || all.length < PERCENTILE_MIN_USERS) return null;
  let below = 0;
  let equal = 0;
  for (const wpm of all) {
    if (wpm < mine) below += 1;
    else if (wpm === mine) equal += 1;
  }
  return Math.round(((below + equal / 2) / all.length) * 100);
}

/** Current (through today or yesterday) and longest runs of consecutive days. */
export function computeStreak(dates: readonly string[], today: string): { current: number; longest: number } {
  const days = new Set(dates);
  let longest = 0;
  for (const date of days) {
    if (days.has(addDays(date, -1))) continue;
    let run = 1;
    while (days.has(addDays(date, run))) run += 1;
    longest = Math.max(longest, run);
  }
  let cursor = days.has(today) ? today : addDays(today, -1);
  let current = 0;
  while (days.has(cursor)) {
    current += 1;
    cursor = addDays(cursor, -1);
  }
  return { current, longest };
}

function topBy(totals: Map<string, number>, limit: number): [string, number][] {
  return [...totals]
    .filter(([key, words]) => key !== '' && words > 0)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
}

/** Builds the insights response from the user's stats rows for the last DAYS days. */
export function buildInsights(input: {
  rows: readonly Omit<FlowStatsRow, 'fixes' | 'takes'>[];
  totals: { words: number; takes: number; fixes: number };
  today: string;
  wpmPercentileOf: (wpm: number | null) => number | null;
}): FlowInsights {
  const { rows, today } = input;
  const recentFrom = addDays(today, -(RECENT_DAYS - 1));
  const daysFrom = addDays(today, -(DAYS - 1));
  const firstWeek = addDays(isoWeekStart(today), -7 * (WEEKS - 1));

  const weekly = Array.from({ length: WEEKS }, (_, i) => ({
    weekStart: addDays(firstWeek, 7 * i),
    words: 0,
    desktopWords: 0,
    mobileWords: 0,
  }));
  const byWeek = new Map(weekly.map((week) => [week.weekStart, week]));
  const byDay = new Map<string, { words: number; apps: Set<string> }>();
  const apps = new Map<string, number>();
  const categories = new Map<string, number>();
  let recentWords = 0;
  let recentMs = 0;

  for (const row of rows) {
    if (row.words <= 0 || row.localDate < daysFrom || row.localDate > addDays(today, 1)) continue;
    const day = byDay.get(row.localDate) ?? { words: 0, apps: new Set<string>() };
    day.words += row.words;
    if (row.app) day.apps.add(row.app);
    byDay.set(row.localDate, day);

    const week = byWeek.get(isoWeekStart(row.localDate));
    if (week) {
      week.words += row.words;
      if (row.platform === 'mobile') week.mobileWords += row.words;
      else week.desktopWords += row.words;
    }

    if (row.localDate >= recentFrom) {
      recentWords += row.words;
      recentMs += row.durationMs;
      apps.set(row.app, (apps.get(row.app) ?? 0) + row.words);
      categories.set(row.category, (categories.get(row.category) ?? 0) + row.words);
    }
  }

  const wpm = computeWpm(recentWords, recentMs);
  return {
    totalWords: input.totals.words,
    totalTakes: input.totals.takes,
    totalFixes: input.totals.fixes,
    wpm,
    wpmPercentile: input.wpmPercentileOf(wpm),
    weekly,
    days: [...byDay]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([date, day]) => ({ date, words: day.words, apps: day.apps.size })),
    streak: computeStreak([...byDay.keys()], today),
    topApps: topBy(apps, 10).map(([app, words]) => ({ app, words })),
    categories: topBy(categories, FLOW_CATEGORIES.length).map(([category, words]) => ({ category, words })),
  };
}

/** Postgres bigint sums arrive as strings; counts past 2^53 are clamped, never NaN. */
export function toCount(value: string | number | null | undefined): number {
  const count = Number(value ?? 0);
  return Number.isFinite(count) ? Math.min(Math.max(0, count), Number.MAX_SAFE_INTEGER) : 0;
}

/**
 * The org whose board the caller sees: the session's active org only if they're
 * still a member (it can be stale), else their membership's org, else none.
 */
export function resolveLeaderboardOrg(
  activeOrganizationId: string | null | undefined,
  membershipOrganizationId: string | null | undefined,
  memberOrganizationIds: readonly string[],
): string | null {
  const orgs = new Set(memberOrganizationIds);
  if (activeOrganizationId && orgs.has(activeOrganizationId)) return activeOrganizationId;
  if (membershipOrganizationId && orgs.has(membershipOrganizationId)) return membershipOrganizationId;
  return null;
}

/**
 * Ranks visible members by words (ties share a rank, 1, 1, 3), keeps people
 * with words, caps at LEADERBOARD_LIMIT. `me` is the caller when they're not in
 * the list (unranked when hidden or with no words).
 */
export function rankLeaderboard(
  candidates: readonly (LeaderboardCandidate & { hidden: boolean })[],
  meId: string,
): { members: LeaderboardEntry[]; me: LeaderboardEntry | null; hidden: boolean } {
  const self = candidates.find((candidate) => candidate.userId === meId);
  const hidden = Boolean(self?.hidden);
  const ranked = candidates
    .filter((candidate) => !candidate.hidden && candidate.words > 0)
    .sort(
      (a, b) =>
        b.words - a.words || (a.name ?? '').localeCompare(b.name ?? '') || a.userId.localeCompare(b.userId),
    )
    .map(({ hidden: _hidden, ...candidate }) => ({ ...candidate, rank: 0, isMe: candidate.userId === meId }));
  ranked.forEach((entry, i) => {
    entry.rank = i > 0 && ranked[i - 1].words === entry.words ? ranked[i - 1].rank : i + 1;
  });
  const members = ranked.slice(0, LEADERBOARD_LIMIT);
  if (members.some((entry) => entry.isMe) || !self) return { members, me: null, hidden };
  const mine = ranked.find((entry) => entry.isMe);
  const { hidden: _hidden, ...profile } = self;
  return { members, me: mine ?? { ...profile, rank: null, isMe: true }, hidden };
}
