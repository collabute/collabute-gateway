import type {
  YearInReviewActionExample,
  YearInReviewActionSource,
  YearInReviewFlowApps,
  YearInReviewMeetings,
  YearInReviewPeople,
  YearInReviewPersona,
  YearInReviewTalk,
} from './year-in-review.types';

/** Pure helpers for the year in review: time zones, bucketing, people, talk share, actions, Flow apps. */

export const YEAR_IN_REVIEW_YEAR = 2026;
/** `flow_daily_stats` starts here. */
export const FLOW_APPS_SINCE = '2026-11-11';
export const FLOW_APPS_MIN_WORDS = 200;
/**
 * A meeting counts only when it ran 2 minutes to 4 hours. About a third of recordings are
 * under a minute (false starts), and longer ones were almost always left running.
 */
export const MIN_MEETING_MINUTES = 2;
export const MAX_MEETING_MINUTES = 4 * 60;
/** Only finished meetings count (IN_PROGRESS rows can be stuck with no end). */
export const HAPPENED_STATUSES = ['COMPLETED'] as const;
export const TALK_MIN_MEETINGS = 3;
/** Shorter transcripts are too small to say who did the talking. */
export const TALK_MIN_TRANSCRIPT_CHARS = 500;
/** 72% of Flow words are categorised 'other', which says nothing about the user. */
export const FLOW_EXCLUDED_CATEGORIES = new Set(['', 'other']);

const TOP_PEOPLE = 5;
const ACTION_EXAMPLES = 5;
const TOP_APPS = 5;
const TOP_CATEGORIES = 3;
const MAX_TITLE_LENGTH = 200;

// ---------------------------------------------------------------------------
// Time zones
// ---------------------------------------------------------------------------

export function isValidTimeZone(timezone: unknown): timezone is string {
  if (typeof timezone !== 'string' || !timezone.trim() || timezone.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone });
    return true;
  } catch {
    return false;
  }
}

/** The user's saved zone, else the zone the app sent, else UTC. */
export function resolveTimeZone(
  userTimezone: string | null | undefined,
  queryTimezone: unknown,
): string {
  if (isValidTimeZone(userTimezone)) return userTimezone;
  if (isValidTimeZone(queryTimezone)) return queryTimezone;
  return 'UTC';
}

export interface LocalParts {
  year: number;
  /** 1..12 */
  month: number;
  day: number;
  /** 0..23 */
  hour: number;
  minute: number;
  second: number;
  /** 0 = Sunday */
  weekday: number;
  /** YYYY-MM-DD */
  date: string;
}

const WEEKDAYS: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatterFor(timezone: string): Intl.DateTimeFormat {
  let formatter = formatters.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    // Zones are validated before use, so this stays small (one entry per zone in use).
    formatters.set(timezone, formatter);
  }
  return formatter;
}

export function localParts(at: Date, timezone: string): LocalParts {
  const parts: Record<string, string> = {};
  for (const part of formatterFor(timezone).formatToParts(at)) parts[part.type] = part.value;
  const year = Number(parts.year);
  const month = Number(parts.month);
  const day = Number(parts.day);
  return {
    year,
    month,
    day,
    hour: Number(parts.hour) % 24,
    minute: Number(parts.minute),
    second: Number(parts.second),
    weekday: WEEKDAYS[parts.weekday] ?? 0,
    date: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
  };
}

/** How far the zone's wall clock is ahead of UTC at `at`, in ms. */
function zoneOffsetMs(at: number, timezone: string): number {
  const p = localParts(new Date(at), timezone);
  const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return wall - Math.floor(at / 1000) * 1000;
}

/** The UTC instant of local midnight on the given date in `timezone`. */
export function zonedMidnightUtc(year: number, month: number, day: number, timezone: string): Date {
  const wall = Date.UTC(year, month - 1, day);
  const first = wall - zoneOffsetMs(wall, timezone);
  // Re-check at the candidate: the offset can differ across a DST change.
  return new Date(wall - zoneOffsetMs(first, timezone));
}

/** [start, end) of the local calendar year as UTC instants. */
export function yearBounds(year: number, timezone: string): { start: Date; end: Date } {
  return {
    start: zonedMidnightUtc(year, 1, 1, timezone),
    end: zonedMidnightUtc(year + 1, 1, 1, timezone),
  };
}

// ---------------------------------------------------------------------------
// Meetings
// ---------------------------------------------------------------------------

/** The meeting's minutes, or null when it has no end or ran under 2 minutes or over 4 hours. */
export function meetingMinutes(start: Date, end: Date | null | undefined): number | null {
  if (!end) return null;
  const minutes = (end.getTime() - start.getTime()) / 60_000;
  if (!Number.isFinite(minutes) || minutes < MIN_MEETING_MINUTES || minutes > MAX_MEETING_MINUTES)
    return null;
  return minutes;
}

export interface MeetingRow {
  title: string | null;
  actualStart: Date;
  actualEnd: Date | null;
}

/** Index of the largest count; the first one wins a tie. null when every count is zero. */
function argMax(counts: readonly number[]): number | null {
  let best: number | null = null;
  counts.forEach((count, index) => {
    if (count > 0 && (best === null || count > counts[best])) best = index;
  });
  return best;
}

export function titleOrUntitled(title: string | null | undefined): string {
  const trimmed = title?.trim();
  if (!trimmed) return 'Untitled meeting';
  return trimmed.length > MAX_TITLE_LENGTH ? `${trimmed.slice(0, MAX_TITLE_LENGTH - 1)}…` : trimmed;
}

/**
 * Buckets meetings by local month, weekday, hour and day. Rows outside the local `year`, and
 * rows without a 2-minute to 4-hour duration, are left out of every figure.
 */
export function summarizeMeetings(
  rows: readonly MeetingRow[],
  timezone: string,
  year: number,
): YearInReviewMeetings {
  const perMonth = Array<number>(12).fill(0);
  const perWeekday = Array<number>(7).fill(0);
  const perHour = Array<number>(24).fill(0);
  const perDay = new Map<string, number>();
  let count = 0;
  let totalMinutes = 0;
  let longest: { minutes: number; title: string | null; date: string } | null = null;

  for (const row of rows) {
    const minutes = meetingMinutes(row.actualStart, row.actualEnd);
    if (minutes === null) continue;
    const local = localParts(row.actualStart, timezone);
    if (local.year !== year) continue;
    count += 1;
    perMonth[local.month - 1] += 1;
    perWeekday[local.weekday] += 1;
    perHour[local.hour] += 1;
    perDay.set(local.date, (perDay.get(local.date) ?? 0) + 1);
    totalMinutes += minutes;
    if (!longest || minutes > longest.minutes)
      longest = { minutes, title: row.title, date: local.date };
  }

  let busiestDay: { date: string; count: number } | null = null;
  for (const [date, dayCount] of perDay) {
    if (
      !busiestDay ||
      dayCount > busiestDay.count ||
      (dayCount === busiestDay.count && date < busiestDay.date)
    ) {
      busiestDay = { date, count: dayCount };
    }
  }

  return {
    count,
    totalMinutes: Math.round(totalMinutes),
    averageMinutes: count ? Math.round(totalMinutes / count) : 0,
    perMonth,
    busiestWeekday: argMax(perWeekday),
    busiestHour: argMax(perHour),
    busiestDay,
    longest: longest
      ? {
          minutes: Math.round(longest.minutes),
          title: titleOrUntitled(longest.title),
          date: longest.date,
        }
      : null,
  };
}

// ---------------------------------------------------------------------------
// People
// ---------------------------------------------------------------------------

export interface ParticipantIdentity {
  matchedUserId: string | null;
  email: string | null;
  displayName: string | null;
}

function normalized(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase();
  return trimmed ? trimmed : null;
}

/** One key per person: the matched user, else the email, else the display name. */
export function participantKey(participant: ParticipantIdentity): string | null {
  const matched = participant.matchedUserId?.trim();
  if (matched) return `user:${matched}`;
  const email = normalized(participant.email);
  if (email) return `email:${email}`;
  const name = normalized(participant.displayName);
  return name ? `name:${name}` : null;
}

export interface SelfIdentity {
  userId: string;
  email: string | null;
  name: string | null;
}

/**
 * The user themself: their matched id or their email. A row with neither id nor email
 * that carries the user's own name is treated as them too.
 */
export function isSelf(participant: ParticipantIdentity, self: SelfIdentity): boolean {
  if (participant.matchedUserId && participant.matchedUserId === self.userId) return true;
  const email = normalized(participant.email);
  if (email && email === normalized(self.email)) return true;
  if (!participant.matchedUserId && !email) {
    const name = normalized(participant.displayName);
    return Boolean(name && name === normalized(self.name));
  }
  return false;
}

export interface PeopleRow extends ParticipantIdentity {
  /** Earliest start of any of the user's meetings this person was in. */
  firstSeen: Date;
  /** The user's meetings this person was in during the year. */
  yearMeetings: number;
  /** Minutes of those meetings. */
  yearMinutes: number;
}

export function summarizePeople(
  rows: readonly PeopleRow[],
  self: SelfIdentity,
  yearStart: Date,
): YearInReviewPeople {
  const people = new Map<
    string,
    { name: string; nameWeight: number; meetings: number; minutes: number; firstSeen: number }
  >();
  for (const row of rows) {
    if (isSelf(row, self)) continue;
    const key = participantKey(row);
    if (!key) continue;
    const name = row.displayName?.trim() || row.email?.trim() || 'Someone';
    const existing = people.get(key);
    if (!existing) {
      people.set(key, {
        name,
        nameWeight: row.yearMeetings,
        meetings: row.yearMeetings,
        minutes: row.yearMinutes,
        firstSeen: row.firstSeen.getTime(),
      });
      continue;
    }
    existing.meetings += row.yearMeetings;
    existing.minutes += row.yearMinutes;
    existing.firstSeen = Math.min(existing.firstSeen, row.firstSeen.getTime());
    if (row.yearMeetings > existing.nameWeight) {
      existing.name = name;
      existing.nameWeight = row.yearMeetings;
    }
  }

  const met = [...people.values()].filter((person) => person.meetings > 0);
  const top = [...met]
    .sort(
      (a, b) => b.meetings - a.meetings || b.minutes - a.minutes || a.name.localeCompare(b.name),
    )
    .slice(0, TOP_PEOPLE)
    .map((person) => ({
      name: person.name,
      meetings: person.meetings,
      minutes: Math.round(person.minutes),
    }));

  return {
    top,
    distinct: met.length,
    newThisYear: met.filter((person) => person.firstSeen >= yearStart.getTime()).length,
  };
}

// ---------------------------------------------------------------------------
// Talk share
// ---------------------------------------------------------------------------

export function personaFor(share: number): YearInReviewPersona {
  if (share < 0.3) return 'listener';
  if (share <= 0.55) return 'collaborator';
  return 'driver';
}

/** Per-meeting transcript text totals, from one aggregate over the meeting's segments. */
export interface TalkRow {
  createdBy: string | null;
  /** meetings.mode */
  mode: string;
  /** transcriptions.source */
  source: string;
  /** Meeting length (actual start to end). */
  minutes: number;
  /** Characters of all final segments. */
  totalChars: number;
  /** Characters of segments whose speaker_id is the recorder (the mic channel, 'me'). */
  userChars: number;
}

/**
 * Whether the user's share of this meeting's talk can be trusted. Measured in characters of
 * segment text, not segment times: desktop (LEGACY) segment times are coarse Unix timestamps
 * and most segments have zero duration.
 *
 * Counts only desktop recordings the user made (`created_by`) in STANDARD mode, where the mic
 * channel ('me', `speaker_id` = the recorder) is the user and system audio is everyone else.
 * MEETING_ROOM recordings have no speaker labels; bot (RECALL_CANONICAL) transcripts are left
 * out. Both the user and someone else must have spoken, and the transcript must have at least
 * 500 characters.
 */
export function isTalkMeasurable(row: TalkRow, userId: string): boolean {
  return (
    row.createdBy === userId &&
    row.mode === 'STANDARD' &&
    row.source === 'LEGACY' &&
    row.totalChars >= TALK_MIN_TRANSCRIPT_CHARS &&
    row.userChars > 0 &&
    row.userChars < row.totalChars
  );
}

/**
 * The user's share of transcript text over measurable meetings; null under 3 of them.
 * `minutesPerMeeting` is that share of those meetings' average length.
 */
export function summarizeTalk(rows: readonly TalkRow[], userId: string): YearInReviewTalk | null {
  let userChars = 0;
  let totalChars = 0;
  let minutes = 0;
  let measured = 0;
  for (const row of rows) {
    if (!isTalkMeasurable(row, userId)) continue;
    measured += 1;
    userChars += row.userChars;
    totalChars += row.totalChars;
    minutes += row.minutes;
  }
  if (measured < TALK_MIN_MEETINGS) return null;
  const share = Math.round((userChars / totalChars) * 1000) / 1000;
  return {
    share,
    minutesPerMeeting: Math.round(share * (minutes / measured) * 10) / 10,
    persona: personaFor(share),
    meetingsMeasured: measured,
  };
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

export interface ActionRow {
  title: string | null;
  /** proposal.providerType, e.g. 'LINEAR'. */
  providerType: string | null;
  /** meetings.source */
  meetingSource: string | null;
  meetingStart: Date;
}

const MEETING_PLATFORMS: Record<string, YearInReviewActionSource> = {
  GOOGLE_MEET: 'google_meet',
  ZOOM: 'zoom',
  TEAMS: 'teams',
};

/** The task tracker it went to, else the meeting's platform, else 'collabute'. */
export function actionSource(row: ActionRow): string {
  const provider = row.providerType?.trim().toLowerCase();
  if (provider) return provider;
  return (row.meetingSource && MEETING_PLATFORMS[row.meetingSource]) || 'collabute';
}

/**
 * Up to 5 examples from rows ordered most recent first: one per source first, then the most
 * recent of the rest, returned most recent first. Rows without a title are skipped.
 */
export function pickActionExamples(
  rows: readonly ActionRow[],
  timezone: string,
  limit = ACTION_EXAMPLES,
): YearInReviewActionExample[] {
  const candidates = rows
    .map((row, index) => ({ row, index, source: actionSource(row) }))
    .filter(({ row }) => Boolean(row.title?.trim()));
  const picked = new Set<number>();
  const seenSources = new Set<string>();
  for (const candidate of candidates) {
    if (picked.size >= limit) break;
    if (seenSources.has(candidate.source)) continue;
    seenSources.add(candidate.source);
    picked.add(candidate.index);
  }
  for (const candidate of candidates) {
    if (picked.size >= limit) break;
    picked.add(candidate.index);
  }
  return candidates
    .filter(({ index }) => picked.has(index))
    .map(({ row, source }) => ({
      title: titleOrUntitled(row.title),
      date: localParts(row.meetingStart, timezone).date,
      source,
    }));
}

// ---------------------------------------------------------------------------
// Flow apps
// ---------------------------------------------------------------------------

export interface FlowAppRow {
  app: string;
  category: string;
  words: number;
  /** YYYY-MM-DD */
  firstDate: string;
}

function shareOf(part: number, total: number): number {
  return Math.round((part / total) * 1000) / 1000;
}

function topShares(totals: Map<string, number>, limit: number, total: number): [string, number][] {
  return [...totals]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, words]) => [name, shareOf(words, total)]);
}

export function summarizeFlowApps(rows: readonly FlowAppRow[]): YearInReviewFlowApps | null {
  const used = rows.filter((row) => row.words > 0 && row.firstDate >= FLOW_APPS_SINCE);
  const words = used.reduce((sum, row) => sum + row.words, 0);
  if (words < FLOW_APPS_MIN_WORDS) return null;
  const apps = new Map<string, number>();
  const categories = new Map<string, number>();
  let since = used[0].firstDate;
  for (const row of used) {
    if (row.firstDate < since) since = row.firstDate;
    if (row.app) apps.set(row.app, (apps.get(row.app) ?? 0) + row.words);
    if (!FLOW_EXCLUDED_CATEGORIES.has(row.category))
      categories.set(row.category, (categories.get(row.category) ?? 0) + row.words);
  }
  return {
    since,
    words,
    apps: topShares(apps, TOP_APPS, words).map(([app, share]) => ({ app, share })),
    categories: topShares(categories, TOP_CATEGORIES, words).map(([category, share]) => ({
      category,
      share,
    })),
  };
}

/** Postgres numerics and bigints can arrive as strings. */
export function toNumber(value: unknown): number {
  const number = Number(value ?? 0);
  return Number.isFinite(number) ? number : 0;
}
