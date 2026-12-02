import { Injectable, Logger } from '@nestjs/common';
import { and, eq, gte, inArray, isNotNull, lt, lte, or, sql, type SQL } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { flowDailyStats, member, user } from '@/database/schema';
import { meetings } from '@/database/schema/meetings';
import { buildMeetingAccessCondition } from '@/intelligence/retrieval/meeting-access-condition';
import {
  FLOW_APPS_SINCE,
  HAPPENED_STATUSES,
  MAX_MEETING_MINUTES,
  MIN_MEETING_MINUTES,
  YEAR_IN_REVIEW_YEAR,
  pickActionExamples,
  resolveTimeZone,
  summarizeFlowApps,
  summarizeMeetings,
  summarizePeople,
  summarizeTalk,
  toNumber,
  yearBounds,
  yearInReviewCacheKey,
  type ActionRow,
  type FlowAppRow,
  type MeetingRow,
  type PeopleRow,
  type TalkRow,
} from './year-in-review';
import type { YearInReview2026 } from './year-in-review.types';

/** Stats move slowly; one computation per user and zone per day. */
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const CACHE_MAX_ENTRIES = 2_000;
/** Far above a year of real meetings; a guard, not a product limit. */
const MEETING_ROWS_LIMIT = 20_000;
/** Enough recent actions to find 5 from varied sources. */
const ACTION_CANDIDATES = 50;

/**
 * The meetings a year in review counts: the user's own (created or matched as a participant),
 * finished, 2 minutes to 4 hours long, in organizations the user is a member of. ANDed with the
 * canonical meeting access rule for those organizations, so nothing outside what the user can
 * already see is ever read. Renders against the unaliased `meetings` table.
 */
export function buildYearInReviewScope(userId: string, organizationIds: readonly string[]): SQL {
  return and(
    inArray(meetings.organizationId, [...organizationIds]),
    or(
      ...organizationIds.map((organizationId) =>
        buildMeetingAccessCondition({ userId, organizationId }),
      ),
    ),
    sql`(${meetings.createdBy} = ${userId} or exists (
      select 1 from meeting_participants mp_self
      where mp_self.meeting_id = ${meetings.id} and mp_self.matched_user_id = ${userId}
    ))`,
    inArray(meetings.status, [...HAPPENED_STATUSES]),
    isNotNull(meetings.actualStart),
    isNotNull(meetings.actualEnd),
    sql`extract(epoch from (${meetings.actualEnd} - ${meetings.actualStart})) between ${MIN_MEETING_MINUTES * 60} and ${MAX_MEETING_MINUTES * 60}`,
  ) as SQL;
}

interface CacheEntry {
  at: number;
  value: Promise<YearInReview2026>;
}

/** "Your 2026 in Collabute": one user's own stats. Counts, names and titles only; never transcript text. */
@Injectable()
export class YearInReviewService {
  private readonly logger = new Logger(YearInReviewService.name);
  /** Promises are cached, so concurrent first requests share one computation. */
  private readonly cache = new Map<string, CacheEntry>();

  constructor(private readonly drizzle: DrizzleService) {}

  async get(userId: string, queryTimezone: unknown, now = new Date()): Promise<YearInReview2026> {
    const db = this.drizzle.db;
    const [[profile], memberships] = await Promise.all([
      db
        .select({ timezone: user.timezone, email: user.email, name: user.name })
        .from(user)
        .where(eq(user.id, userId))
        .limit(1),
      db
        .select({ organizationId: member.organizationId })
        .from(member)
        .where(eq(member.userId, userId)),
    ]);
    const timezone = resolveTimeZone(profile?.timezone, queryTimezone);
    const organizationIds = [...new Set(memberships.map((row) => row.organizationId))].sort();
    // Membership is part of the key: leaving an org takes its meetings out on the next request.
    const key = yearInReviewCacheKey(userId, timezone, organizationIds);

    const cached = this.cache.get(key);
    if (cached && now.getTime() - cached.at < CACHE_TTL_MS) return cached.value;

    const entry: CacheEntry = {
      at: now.getTime(),
      value: this.compute({
        userId,
        email: profile?.email ?? null,
        name: profile?.name ?? null,
        timezone,
        organizationIds,
        now,
      }),
    };
    this.remember(key, entry);
    entry.value.catch(() => {
      if (this.cache.get(key) === entry) this.cache.delete(key);
    });
    return entry.value;
  }

  private remember(key: string, entry: CacheEntry): void {
    this.cache.delete(key);
    while (this.cache.size >= CACHE_MAX_ENTRIES) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
    }
    this.cache.set(key, entry);
  }

  private async compute(input: {
    userId: string;
    email: string | null;
    name: string | null;
    timezone: string;
    organizationIds: string[];
    now: Date;
  }): Promise<YearInReview2026> {
    const { userId, timezone, organizationIds } = input;
    const year = YEAR_IN_REVIEW_YEAR;
    const bounds = yearBounds(year, timezone);
    const hasOrgs = organizationIds.length > 0;
    const scope = hasOrgs ? buildYearInReviewScope(userId, organizationIds) : null;

    const [meetingRows, peopleRows, talkRows, actions, flowRows] = await Promise.all([
      scope ? this.loadMeetings(scope, bounds) : Promise.resolve([]),
      scope ? this.loadPeople(scope, bounds) : Promise.resolve([]),
      scope ? this.loadTalk(scope, bounds, userId) : Promise.resolve([]),
      scope ? this.loadActions(scope, bounds) : Promise.resolve({ total: 0, rows: [] }),
      this.loadFlowApps(userId, year),
    ]);

    return {
      year,
      timezone,
      generatedAt: input.now.toISOString(),
      meetings: summarizeMeetings(meetingRows, timezone, year),
      people: summarizePeople(
        peopleRows,
        { userId, email: input.email, name: input.name },
        bounds.start,
      ),
      talk: summarizeTalk(talkRows, userId),
      actions: { count: actions.total, examples: pickActionExamples(actions.rows, timezone) },
      flowApps: summarizeFlowApps(flowRows),
    };
  }

  private loadMeetings(scope: SQL, bounds: { start: Date; end: Date }): Promise<MeetingRow[]> {
    return this.drizzle.db
      .select({
        title: meetings.title,
        actualStart: meetings.actualStart,
        actualEnd: meetings.actualEnd,
      })
      .from(meetings)
      .where(
        and(scope, gte(meetings.actualStart, bounds.start), lt(meetings.actualStart, bounds.end)),
      )
      .limit(MEETING_ROWS_LIMIT) as Promise<MeetingRow[]>;
  }

  /**
   * Participants of all of the user's meetings up to the year's end, one row per
   * (matched user, email, name) with first-seen and the in-year meeting ids and minutes.
   * Keying, merging and leaving out the user happen in `summarizePeople`.
   */
  private async loadPeople(scope: SQL, bounds: { start: Date; end: Date }): Promise<PeopleRow[]> {
    const start = bounds.start.toISOString();
    const result = await this.drizzle.db.execute<{
      matched_user_id: string | null;
      email: string | null;
      display_name: string | null;
      first_seen: Date | string;
      year_meeting_ids: string[] | null;
      year_meeting_minutes: (number | string)[] | null;
    }>(sql`
      with scoped as (
        select ${meetings.id} as id, ${meetings.actualStart} as actual_start, ${meetings.actualEnd} as actual_end
        from ${meetings}
        where ${scope} and ${meetings.actualStart} < ${bounds.end.toISOString()}::timestamptz
      ),
      per_meeting as (
        select p.meeting_id,
          p.matched_user_id,
          lower(nullif(trim(p.email), '')) as email,
          lower(trim(p.display_name)) as name_key,
          max(p.display_name) as display_name
        from meeting_participants p
        join scoped s on s.id = p.meeting_id
        group by 1, 2, 3, 4
      )
      select pm.matched_user_id,
        pm.email,
        max(pm.display_name) as display_name,
        min(s.actual_start) as first_seen,
        array_agg(s.id order by s.id)
          filter (where s.actual_start >= ${start}::timestamptz) as year_meeting_ids,
        array_agg((extract(epoch from (s.actual_end - s.actual_start)) / 60)::float8 order by s.id)
          filter (where s.actual_start >= ${start}::timestamptz) as year_meeting_minutes
      from per_meeting pm
      join scoped s on s.id = pm.meeting_id
      group by pm.matched_user_id, pm.email, pm.name_key
    `);
    return result.rows.map((row) => ({
      matchedUserId: row.matched_user_id,
      email: row.email,
      displayName: row.display_name,
      firstSeen: new Date(row.first_seen),
      yearMeetings: (row.year_meeting_ids ?? []).map((meetingId, index) => ({
        meetingId,
        minutes: toNumber(row.year_meeting_minutes?.[index]),
      })),
    }));
  }

  /**
   * Characters of transcript text per in-year desktop meeting: all final segments, and those
   * whose speaker is the recorder. Text, not segment times: desktop segment times are coarse.
   */
  private async loadTalk(
    scope: SQL,
    bounds: { start: Date; end: Date },
    userId: string,
  ): Promise<TalkRow[]> {
    const result = await this.drizzle.db.execute<{
      created_by: string | null;
      mode: string;
      source: string;
      minutes: number | string;
      total_chars: number | string;
      user_chars: number | string;
    }>(sql`
      with scoped as (
        select ${meetings.id} as id,
          ${meetings.organizationId} as organization_id,
          ${meetings.createdBy} as created_by,
          ${meetings.mode} as mode,
          extract(epoch from (${meetings.actualEnd} - ${meetings.actualStart})) / 60 as minutes
        from ${meetings}
        where ${scope}
          and ${meetings.createdBy} = ${userId}
          and ${meetings.mode} = 'STANDARD'
          and ${meetings.actualStart} >= ${bounds.start.toISOString()}::timestamptz
          and ${meetings.actualStart} < ${bounds.end.toISOString()}::timestamptz
      )
      select s.created_by,
        s.mode::text as mode,
        tr.source::text as source,
        s.minutes::float8 as minutes,
        coalesce(sum(length(seg.text)), 0)::bigint as total_chars,
        coalesce(sum(length(seg.text)) filter (where seg.speaker_id = s.created_by), 0)::bigint as user_chars
      from scoped s
      join transcriptions tr on tr.meeting_id = s.id and tr.organization_id = s.organization_id
      join transcription_segments seg on seg.transcription_id = tr.id
      where tr.is_canonical and tr.source = 'LEGACY' and seg.is_final
      group by s.id, s.created_by, s.mode, tr.source, s.minutes
    `);
    return result.rows.map((row) => ({
      createdBy: row.created_by,
      mode: row.mode,
      source: row.source,
      minutes: toNumber(row.minutes),
      totalChars: toNumber(row.total_chars),
      userChars: toNumber(row.user_chars),
    }));
  }

  /** The year's action items on the user's meetings: the count, and the most recent candidates for examples. */
  private async loadActions(
    scope: SQL,
    bounds: { start: Date; end: Date },
  ): Promise<{ total: number; rows: ActionRow[] }> {
    const result = await this.drizzle.db.execute<{
      title: string | null;
      provider_type: string | null;
      meeting_source: string | null;
      meeting_start: Date | string;
      total: number | string;
    }>(sql`
      with scoped as (
        select ${meetings.id} as id,
          ${meetings.organizationId} as organization_id,
          ${meetings.source} as source,
          ${meetings.actualStart} as actual_start
        from ${meetings}
        where ${scope}
          and ${meetings.actualStart} >= ${bounds.start.toISOString()}::timestamptz
          and ${meetings.actualStart} < ${bounds.end.toISOString()}::timestamptz
      )
      select a.proposal->>'title' as title,
        a.proposal->>'providerType' as provider_type,
        s.source::text as meeting_source,
        s.actual_start as meeting_start,
        (count(*) over ())::int as total
      from meeting_detected_actions a
      join scoped s on s.id = a.meeting_id and s.organization_id = a.organization_id
      where a.status <> 'DISMISSED'
      order by s.actual_start desc, a.created_at desc
      limit ${ACTION_CANDIDATES}
    `);
    return {
      total: toNumber(result.rows[0]?.total),
      rows: result.rows.map((row) => ({
        title: row.title,
        providerType: row.provider_type,
        meetingSource: row.meeting_source,
        meetingStart: new Date(row.meeting_start),
      })),
    };
  }

  private async loadFlowApps(userId: string, year: number): Promise<FlowAppRow[]> {
    const rows = await this.drizzle.db
      .select({
        app: flowDailyStats.app,
        category: flowDailyStats.category,
        words: sql<string>`sum(${flowDailyStats.words})::bigint`,
        firstDate: sql<string>`min(${flowDailyStats.localDate})::text`,
      })
      .from(flowDailyStats)
      .where(
        and(
          eq(flowDailyStats.userId, userId),
          gte(flowDailyStats.localDate, FLOW_APPS_SINCE),
          lte(flowDailyStats.localDate, `${year}-12-31`),
        ),
      )
      .groupBy(flowDailyStats.app, flowDailyStats.category);
    return rows.map((row) => ({
      app: row.app,
      category: row.category,
      words: toNumber(row.words),
      firstDate: row.firstDate,
    }));
  }
}
