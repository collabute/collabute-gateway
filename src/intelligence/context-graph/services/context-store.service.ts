import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { buildMeetingAccessCondition } from '@/intelligence/retrieval/meeting-access-condition';
import { isoString, textArray, toNumber, vectorParam } from '../context-sql';

export interface MeetingContext {
  id: string;
  title: string;
  summary?: string;
  startTime: string;
  endTime?: string;
  relevanceScore: number;
  decisions?: string[];
  participants?: string[];
}

export interface DecisionContext {
  id: string;
  title: string;
  description: string;
  decisionType: string;
  confidence: number;
  status: string;
  madeAt: string;
  relevanceScore: number;
  madeBy?: string;
  meetingTitle?: string;
  sourceType?: string;
  sourceId?: string;
}

export interface TaskContext {
  id: string;
  title: string;
  status: string;
  priority: string;
  relevanceScore: number;
  assignee?: string;
  relatedDecision?: string;
}

export interface TopicContext {
  id: string;
  name: string;
  description?: string;
  relevanceScore: number;
  mentionCount?: number;
}

export interface MeetingAccess {
  userId: string;
  organizationId: string;
}

/** Tasks still open (the graph's TODO / IN_PROGRESS). */
const OPEN_TASK_STATUSES = ['PENDING', 'IN_PROGRESS'];

type Row = Record<string, unknown>;

const MEETING_START = sql`coalesce(meetings.actual_start, meetings.scheduled_start, meetings.created_at)`;
/** Meetings that have started and been recorded, as in the graph (it only held meetings that sent `meeting.completed`). */
export const MEETING_HELD = sql`(${MEETING_START} <= now() and meetings.status in ('PROCESSING', 'TRANSCRIPT_READY', 'COMPLETED'))`;
const MEETING_SUMMARY = sql`(
  select ms.summary
  from transcriptions t
  join meeting_summaries ms on ms.transcription_id = t.id
  where t.meeting_id = meetings.id
  order by ms.processed_at desc
  limit 1
)`;

/**
 * Postgres reads behind Flow's org memory: meetings, decisions, topics and
 * tasks, each from the table that owns it. Meetings are always filtered by
 * the caller's meeting access (buildMeetingAccessCondition), so nothing here
 * widens what a user can see.
 */
@Injectable()
export class ContextStoreService {
  constructor(private readonly drizzle: DrizzleService) {}

  private async rows(query: SQL): Promise<Row[]> {
    const result = await this.drizzle.db.execute<Row>(query);
    return result.rows;
  }

  /** A decision is visible when it came from Slack/manual input or from a meeting the user can see. */
  private decisionVisible(access: MeetingAccess): SQL {
    return sql`(
      d.source_type in ('slack', 'manual')
      or exists (
        select 1 from meetings
        where meetings.id = d.source_id
          and ${buildMeetingAccessCondition(access)}
      )
    )`;
  }

  private toDecision(row: Row, score?: number): DecisionContext {
    return {
      id: String(row.id),
      title: String(row.title ?? ''),
      description: String(row.description ?? ''),
      decisionType: String(row.decision_type ?? 'unknown'),
      confidence: toNumber(row.confidence, 0.5),
      status: String(row.status ?? 'ACTIVE'),
      madeAt: isoString(row.made_at),
      relevanceScore: score ?? toNumber(row.confidence, 0.5),
      ...(row.source_type ? { sourceType: String(row.source_type) } : {}),
      ...(row.source_id ? { sourceId: String(row.source_id) } : {}),
      ...(row.made_by ? { madeBy: String(row.made_by) } : {}),
      ...(row.meeting_title ? { meetingTitle: String(row.meeting_title) } : {}),
    };
  }

  async recentDecisions(input: {
    access: MeetingAccess;
    days?: number;
    limit: number;
    longTermOnly?: boolean;
  }): Promise<DecisionContext[]> {
    const { access } = input;
    const rows = await this.rows(sql`
      select d.*
      from context_decisions d
      where d.organization_id = ${access.organizationId}
        ${input.longTermOnly === false ? sql`` : sql`and d.memory_tier = 'long'`}
        ${input.days ? sql`and d.made_at > now() - make_interval(days => ${input.days}::int)` : sql``}
        and ${this.decisionVisible(access)}
      order by d.made_at desc
      limit ${input.limit}
    `);
    return rows.map((row) => this.toDecision(row));
  }

  async semanticDecisions(input: {
    access: MeetingAccess;
    embedding: number[];
    limit: number;
  }): Promise<DecisionContext[]> {
    const { access } = input;
    const rows = await this.rows(sql`
      select d.*, 1 - (d.embedding <=> ${vectorParam(input.embedding)}) as score
      from context_decisions d
      where d.organization_id = ${access.organizationId}
        and d.memory_tier = 'long'
        and d.embedding is not null
        and ${this.decisionVisible(access)}
      order by d.embedding <=> ${vectorParam(input.embedding)}
      limit ${input.limit}
    `);
    return rows.map((row) => this.toDecision(row, toNumber(row.score)));
  }

  /**
   * Decisions for an org, newest first. With `userId`, only decisions the user
   * can see (Slack/manual, or from a meeting they can see); internal callers
   * leave it out.
   */
  async organizationDecisions(input: {
    organizationId: string;
    userId?: string;
    days?: number;
    limit: number;
  }): Promise<DecisionContext[]> {
    const rows = await this.rows(sql`
      select d.*, m.title as meeting_title, u.name as made_by
      from context_decisions d
      left join meetings m on m.id = d.source_id and m.organization_id = d.organization_id
      left join "user" u on u.id = d.made_by_user_id
      where d.organization_id = ${input.organizationId}
        ${input.days ? sql`and d.made_at > now() - make_interval(days => ${input.days}::int)` : sql``}
        ${input.userId ? sql`and ${this.decisionVisible({ userId: input.userId, organizationId: input.organizationId })}` : sql``}
      order by d.made_at desc
      limit ${input.limit}
    `);
    return rows.map((row) => this.toDecision(row));
  }

  /** Decisions the user made or agreed with. */
  async userDecisions(
    userId: string,
    organizationId: string,
    limit: number,
  ): Promise<DecisionContext[]> {
    const rows = await this.rows(sql`
      select d.*
      from context_decisions d
      where d.organization_id = ${organizationId}
        and (d.made_by_user_id = ${userId} or d.agreed_by_user_ids ? ${userId})
      order by d.made_at desc
      limit ${limit}
    `);
    return rows.map((row) => this.toDecision(row, 1));
  }

  /** Decisions made in the given meetings. */
  async decisionsForMeetings(organizationId: string, meetingIds: string[]): Promise<Row[]> {
    if (meetingIds.length === 0) return [];
    return this.rows(sql`
      select d.*
      from context_decisions d
      where d.organization_id = ${organizationId}
        and d.source_id = any(${textArray(meetingIds)})
      order by d.source_start_time nulls last, d.made_at
    `);
  }

  private toMeeting(row: Row, score?: number): MeetingContext {
    return {
      id: String(row.id),
      title: String(row.title ?? 'Untitled Meeting'),
      ...(row.summary ? { summary: String(row.summary) } : {}),
      startTime: isoString(row.start_time),
      ...(row.end_time ? { endTime: isoString(row.end_time) } : {}),
      relevanceScore: score ?? 0.5,
    };
  }

  async recentMeetings(input: {
    access: MeetingAccess;
    limit: number;
    excludeMeetingId?: string;
    attendedOnly?: boolean;
  }): Promise<MeetingContext[]> {
    const rows = await this.rows(sql`
      select meetings.id, meetings.title, ${MEETING_SUMMARY} as summary,
        ${MEETING_START} as start_time,
        coalesce(meetings.actual_end, meetings.scheduled_end) as end_time
      from meetings
      where ${input.attendedOnly ? this.attended(input.access) : buildMeetingAccessCondition(input.access)}
        and ${MEETING_HELD}
        ${input.excludeMeetingId ? sql`and meetings.id <> ${input.excludeMeetingId}` : sql``}
      order by ${MEETING_START} desc
      limit ${input.limit}
    `);
    return rows.map((row) => this.toMeeting(row));
  }

  /** Meetings closest in meaning to the embedding, ranked by their best search chunk. */
  async semanticMeetings(input: {
    access: MeetingAccess;
    embedding: number[];
    limit: number;
  }): Promise<MeetingContext[]> {
    const rows = await this.rows(sql`
      with ranked as (
        select msc.meeting_id, min(msc.embedding <=> ${vectorParam(input.embedding)}) as distance
        from meeting_search_chunks msc
        where msc.organization_id = ${input.access.organizationId}
          and msc.embedding is not null
          and msc.source in ('title', 'summary', 'topic')
        group by msc.meeting_id
      )
      select meetings.id, meetings.title, ${MEETING_SUMMARY} as summary,
        ${MEETING_START} as start_time,
        coalesce(meetings.actual_end, meetings.scheduled_end) as end_time,
        1 - ranked.distance as score
      from ranked
      join meetings on meetings.id = ranked.meeting_id
      where ${buildMeetingAccessCondition(input.access)}
        and ${MEETING_HELD}
      order by ranked.distance
      limit ${input.limit}
    `);
    return rows.map((row) => this.toMeeting(row, toNumber(row.score)));
  }

  /** Meetings the user created or was matched as a participant of. */
  attended(access: MeetingAccess): SQL {
    return sql`(
      meetings.organization_id = ${access.organizationId}
      and (
        meetings.created_by = ${access.userId}
        or exists (
          select 1 from meeting_participants mp
          where mp.meeting_id = meetings.id and mp.matched_user_id = ${access.userId}
        )
      )
    )`;
  }

  /**
   * Topics most discussed across meetings the user can see, from the topics
   * each meeting summary extracted. `days` limits it to recent meetings.
   */
  async topTopics(input: {
    access: MeetingAccess;
    limit: number;
    days?: number;
    attendedOnly?: boolean;
  }): Promise<TopicContext[]> {
    const rows = await this.rows(sql`
      select min(topic->>'id') as id, min(topic->>'name') as name,
        max(topic->>'description') as description,
        count(distinct meetings.id) as mentions
      from meetings
      join transcriptions t on t.meeting_id = meetings.id
      join meeting_summaries ms on ms.transcription_id = t.id
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(ms.topics) = 'array' then ms.topics else '[]'::jsonb end
      ) as topic
      where ${input.attendedOnly ? this.attended(input.access) : buildMeetingAccessCondition(input.access)}
        and coalesce(topic->>'name', '') <> ''
        ${input.days ? sql`and ${MEETING_START} > now() - make_interval(days => ${input.days}::int)` : sql``}
      group by lower(topic->>'name')
      order by mentions desc
      limit ${input.limit}
    `);
    return rows.map((row) => ({
      id: String(row.id ?? row.name),
      name: String(row.name),
      ...(row.description ? { description: String(row.description) } : {}),
      relevanceScore: 0.5,
      mentionCount: toNumber(row.mentions),
    }));
  }

  /** Topics of the given meetings, keyed by meeting id. */
  async topicsForMeetings(meetingIds: string[]): Promise<Map<string, TopicContext[]>> {
    const byMeeting = new Map<string, TopicContext[]>();
    if (meetingIds.length === 0) return byMeeting;
    const rows = await this.rows(sql`
      select distinct on (t.meeting_id, lower(topic->>'name'))
        t.meeting_id, topic->>'id' as id, topic->>'name' as name, topic->>'description' as description
      from transcriptions t
      join meeting_summaries ms on ms.transcription_id = t.id
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(ms.topics) = 'array' then ms.topics else '[]'::jsonb end
      ) as topic
      where t.meeting_id = any(${textArray(meetingIds)})
        and coalesce(topic->>'name', '') <> ''
    `);
    for (const row of rows) {
      const meetingId = String(row.meeting_id);
      const list = byMeeting.get(meetingId) ?? [];
      list.push({
        id: String(row.id ?? row.name),
        name: String(row.name),
        ...(row.description ? { description: String(row.description) } : {}),
        relevanceScore: 0.5,
      });
      byMeeting.set(meetingId, list);
    }
    return byMeeting;
  }

  private toTask(row: Row): TaskContext {
    return {
      id: String(row.id),
      title: String(row.title ?? ''),
      status: String(row.status ?? ''),
      priority: String(row.priority ?? 'MEDIUM'),
      relevanceScore: 0.5,
      ...(row.assignee ? { assignee: String(row.assignee) } : {}),
    };
  }

  async userTasks(userId: string, organizationId: string, limit: number): Promise<TaskContext[]> {
    const rows = await this.rows(sql`
      select tk.id, tk.title, tk.status, tk.priority
      from tasks tk
      join meetings on meetings.id = tk.meeting_id
      where meetings.organization_id = ${organizationId}
        and tk.assignee_id = ${userId}
        and tk.status::text = any(${textArray(OPEN_TASK_STATUSES)})
      order by tk.created_at desc
      limit ${limit}
    `);
    return rows.map((row) => this.toTask(row));
  }

  async organizationTasks(organizationId: string, limit: number): Promise<TaskContext[]> {
    const rows = await this.rows(sql`
      select tk.id, tk.title, tk.status, tk.priority
      from tasks tk
      join meetings on meetings.id = tk.meeting_id
      where meetings.organization_id = ${organizationId}
        and tk.status::text = any(${textArray(OPEN_TASK_STATUSES)})
      order by tk.created_at desc
      limit ${limit}
    `);
    return rows.map((row) => this.toTask(row));
  }

  /** Open tasks assigned to anyone matched as a participant of the meeting. */
  async meetingAttendeeTasks(meetingId: string, organizationId: string): Promise<TaskContext[]> {
    const rows = await this.rows(sql`
      select distinct tk.id, tk.title, tk.status, tk.priority, tk.created_at
      from meeting_participants mp
      join tasks tk on tk.assignee_id = mp.matched_user_id
      join meetings on meetings.id = tk.meeting_id
      where mp.meeting_id = ${meetingId}
        and meetings.organization_id = ${organizationId}
        and tk.status::text = any(${textArray(OPEN_TASK_STATUSES)})
      order by tk.created_at desc
      limit 10
    `);
    return rows.map((row) => this.toTask(row));
  }

  /** Tasks created from the given meetings. */
  async tasksForMeetings(organizationId: string, meetingIds: string[]): Promise<Row[]> {
    if (meetingIds.length === 0) return [];
    return this.rows(sql`
      select tk.id, tk.title, tk.status, tk.priority, tk.meeting_id, tk.created_at, u.name as assignee
      from tasks tk
      join meetings on meetings.id = tk.meeting_id
      left join "user" u on u.id = tk.assignee_id
      where meetings.organization_id = ${organizationId}
        and tk.meeting_id = any(${textArray(meetingIds)})
      order by tk.created_at desc
    `);
  }

  /** Participant display names per meeting. */
  async participantsForMeetings(meetingIds: string[]): Promise<Map<string, string[]>> {
    const byMeeting = new Map<string, string[]>();
    if (meetingIds.length === 0) return byMeeting;
    const rows = await this.rows(sql`
      select meeting_id, display_name from meeting_participants
      where meeting_id = any(${textArray(meetingIds)})
    `);
    for (const row of rows) {
      const list = byMeeting.get(String(row.meeting_id)) ?? [];
      list.push(String(row.display_name));
      byMeeting.set(String(row.meeting_id), list);
    }
    return byMeeting;
  }
}
