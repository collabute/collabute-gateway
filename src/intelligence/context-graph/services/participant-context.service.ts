import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { textArray } from '../context-sql';
import { ContextRetrievalService } from './context-retrieval.service';
import { ContextStoreService, MEETING_HELD } from './context-store.service';

export type ParticipantSource = 'calendar' | 'meeting_transcript';

export interface ParticipantInput {
  email?: string;
  name?: string;
}

export interface UpsertParticipantsInput {
  organizationId: string;
  participants: ParticipantInput[];
  source: ParticipantSource;
  meetingId?: string;
}

export interface UpsertParticipantsResult {
  upserted: number;
  linkedToUsers: number;
}

export interface RelationshipContextInput {
  userId: string;
  organizationId: string;
  meetingTitle?: string;
  participants: ParticipantInput[];
}

export interface RelationshipMeeting {
  id: string;
  title: string;
  startTime: string;
  summary?: string;
}

export interface RelationshipDecision {
  id: string;
  title: string;
  decisionType: string;
  madeAt: string;
}

export interface RelationshipTask {
  id: string;
  title: string;
  status: string;
}

export interface RelationshipTopic {
  id: string;
  name: string;
}

export interface RelationshipParticipant {
  email: string;
  name: string;
  isInternalUser: boolean;
  sharedMeetings: RelationshipMeeting[];
  jointDecisions: RelationshipDecision[];
  openSharedTasks: RelationshipTask[];
  commonTopics: RelationshipTopic[];
  knownContext: string | null;
}

export interface RelationshipContextResult {
  self: {
    recentMeetings: RelationshipMeeting[];
    openTasks: Array<{ id: string; title: string; status: string; priority: string }>;
  };
  participants: RelationshipParticipant[];
  thin: boolean;
}

export interface OpenProblem {
  kind: 'blocker' | 'decision_request';
  id: string;
  title: string;
  detail: string;
  sourceMeetingId: string | null;
  sourceMeetingTitle: string | null;
}

interface PreparedParticipant {
  key: string;
  email: string; // normalized, '' when emailless
  name: string;
  emptyEmail: boolean;
}

/** Caps to keep per-participant collections (and the briefing context) bounded. */
const MAX_LIST_ITEMS = 10;

/**
 * Participant context for the pre-meeting briefings feature, read from
 * meeting_participants. A participant (internal or external) is matched by
 * normalized email per organization, or by name when emailless, and counts as
 * internal when the email belongs to a member. Provides the relationship
 * context that grounds the briefing.
 */
@Injectable()
export class ParticipantContextService {
  private readonly logger = new Logger(ParticipantContextService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly store: ContextStoreService,
    private readonly contextRetrieval: ContextRetrievalService,
  ) {}

  /**
   * Normalize an email for keying: lowercase + trim only. Plus-addressing and
   * dot-stripping are intentionally out of scope to avoid over-merging.
   * Returns '' when the value is absent or not a plausible email.
   */
  private normalizeEmail(email?: string): string {
    const normalized = email?.trim().toLowerCase() ?? '';
    if (!normalized) return '';
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) return '';
    return normalized;
  }

  /**
   * Build the deterministic merge key for a participant within an org.
   * - With a valid email: `${email}|${orgId}`.
   * - Without an email: synthetic `${name}|${orgId}` (flagged emptyEmail), and
   *   never linked to a User.
   * Returns null when neither a usable email nor a name is present.
   */
  private prepareParticipant(
    participant: ParticipantInput,
    organizationId: string,
  ): PreparedParticipant | null {
    const email = this.normalizeEmail(participant.email);
    const name = participant.name?.trim() ?? '';

    if (email) {
      return { key: `${email}|${organizationId}`, email, name, emptyEmail: false };
    }

    if (name) {
      return {
        key: `${name.toLowerCase()}|${organizationId}`,
        email: '',
        name,
        emptyEmail: true,
      };
    }

    return null;
  }

  /**
   * Meeting participants already live in Postgres (meeting_participants, with
   * matched_user_id), so there is nothing to store here. Kept so
   * meeting-service's calls still succeed; reports how many participants were
   * usable and how many match a member of the organization.
   */
  async upsertParticipants(input: UpsertParticipantsInput): Promise<UpsertParticipantsResult> {
    const prepared = input.participants
      .map((participant) => this.prepareParticipant(participant, input.organizationId))
      .filter((participant): participant is PreparedParticipant => participant !== null);
    const emails = prepared.filter((p) => !p.emptyEmail).map((p) => p.email);
    if (emails.length === 0) return { upserted: prepared.length, linkedToUsers: 0 };

    const result = await this.drizzle.db.execute<{ linked: number }>(sql`
      select count(distinct lower(u.email))::int as linked
      from "user" u
      join member mb on mb.user_id = u.id and mb.organization_id = ${input.organizationId}
      where lower(u.email) = any(${textArray(emails)})
    `);
    return {
      upserted: prepared.length,
      linkedToUsers: Number(result.rows[0]?.linked ?? 0),
    };
  }

  /**
   * Build relationship context between the requesting user and each participant:
   * shared meetings, joint decisions, open shared tasks, common topics, plus the
   * requesting user's own recent context. `thin` is true when no participant has
   * any usable shared history (drives the title/theme briefing fallback).
   */
  async getRelationshipContext(
    input: RelationshipContextInput,
  ): Promise<RelationshipContextResult> {
    const self = await this.buildSelfContext(input.userId, input.organizationId);

    const participants: RelationshipParticipant[] = [];
    for (const participant of input.participants) {
      participants.push(await this.buildParticipantContext(input, participant));
    }

    const thin = participants.every(
      (participant) =>
        participant.sharedMeetings.length === 0 &&
        participant.jointDecisions.length === 0 &&
        participant.openSharedTasks.length === 0,
    );

    return { self, participants, thin };
  }

  private async buildSelfContext(
    userId: string,
    organizationId: string,
  ): Promise<RelationshipContextResult['self']> {
    const context = await this.contextRetrieval.getUserContext(userId, organizationId);

    return {
      recentMeetings: context.recentMeetings.slice(0, MAX_LIST_ITEMS).map((meeting) => ({
        id: meeting.id,
        title: meeting.title,
        startTime: meeting.startTime,
        ...(meeting.summary ? { summary: meeting.summary } : {}),
      })),
      openTasks: context.pendingTasks.slice(0, MAX_LIST_ITEMS).map((task) => ({
        id: task.id,
        title: task.title,
        status: task.status,
        priority: task.priority,
      })),
    };
  }

  private async buildParticipantContext(
    input: RelationshipContextInput,
    participant: ParticipantInput,
  ): Promise<RelationshipParticipant> {
    const email = this.normalizeEmail(participant.email);
    const name = participant.name?.trim() ?? '';
    const prepared = this.prepareParticipant(participant, input.organizationId);

    const empty: RelationshipParticipant = {
      email,
      name,
      isInternalUser: false,
      sharedMeetings: [],
      jointDecisions: [],
      openSharedTasks: [],
      commonTopics: [],
      knownContext: null,
    };

    if (!prepared) {
      return empty;
    }

    try {
      const { userId, organizationId } = input;
      const matchesParticipant = prepared.emptyEmail
        ? sql`lower(mp.display_name) = ${prepared.name.toLowerCase()}`
        : sql`lower(mp.email) = ${prepared.email}`;

      const [internalUser, sharedMeetings] = await Promise.all([
        prepared.emptyEmail
          ? Promise.resolve(null)
          : this.drizzle.db
              .execute<{ id: string }>(
                sql`
                select u.id from "user" u
                join member mb on mb.user_id = u.id and mb.organization_id = ${organizationId}
                where lower(u.email) = ${prepared.email}
                limit 1
              `,
              )
              .then((result) => result.rows[0]?.id ?? null),
        this.drizzle.db
          .execute<Record<string, unknown>>(
            sql`
            select meetings.id, meetings.title,
              coalesce(meetings.actual_start, meetings.scheduled_start, meetings.created_at) as start_time
            from meetings
            where ${this.store.attended({ userId, organizationId })}
              and ${MEETING_HELD}
              and exists (
                select 1 from meeting_participants mp
                where mp.meeting_id = meetings.id and ${matchesParticipant}
              )
            order by start_time desc
            limit ${MAX_LIST_ITEMS}
          `,
          )
          .then((result) =>
            result.rows.map((row) => ({
              id: String(row.id),
              title: String(row.title ?? ''),
              startTime:
                row.start_time instanceof Date
                  ? row.start_time.toISOString()
                  : String(row.start_time ?? ''),
            })),
          ),
      ]);

      const meetingIds = sharedMeetings.map((meeting) => meeting.id);
      const [decisionRows, topicsByMeeting, taskRows] = await Promise.all([
        this.store.decisionsForMeetings(organizationId, meetingIds),
        this.store.topicsForMeetings(meetingIds),
        internalUser
          ? this.drizzle.db
              .execute<Record<string, unknown>>(
                sql`
                select tk.id, tk.title, tk.status
                from tasks tk
                join meetings m on m.id = tk.meeting_id
                where m.organization_id = ${organizationId}
                  and tk.status::text in ('PENDING', 'IN_PROGRESS')
                  and (tk.assignee_id = ${userId} or tk.created_by_id = ${userId})
                  and (tk.assignee_id = ${internalUser} or tk.created_by_id = ${internalUser})
                order by tk.created_at desc
                limit ${MAX_LIST_ITEMS}
              `,
              )
              .then((result) => result.rows)
          : Promise.resolve([]),
      ]);

      const isInternalUser = internalUser !== null;
      const jointDecisions = this.mapDecisions(
        decisionRows.map((row) => ({
          id: row.id,
          title: row.title,
          decisionType: row.decision_type,
          madeAt: row.made_at instanceof Date ? row.made_at.toISOString() : row.made_at,
        })),
      );
      const topicSeen = new Set<string>();
      const commonTopics = this.mapTopics(
        [...topicsByMeeting.values()].flat().filter((topic) => {
          const key = topic.name.toLowerCase();
          if (topicSeen.has(key)) return false;
          topicSeen.add(key);
          return true;
        }),
      );
      const openSharedTasks = this.mapTasks(taskRows);

      return {
        email,
        name,
        isInternalUser,
        sharedMeetings,
        jointDecisions,
        openSharedTasks,
        commonTopics,
        knownContext: this.buildKnownContext({
          sharedMeetings,
          jointDecisions,
          openSharedTasks,
          commonTopics,
          isInternalUser,
        }),
      };
    } catch (error) {
      this.logger.error(
        `Failed to build relationship context for participant=${email || name}`,
        error,
      );
      return empty;
    }
  }

  private mapDecisions(value: unknown): RelationshipDecision[] {
    return this.asRecords(value)
      .slice(0, MAX_LIST_ITEMS)
      .map((d) => ({
        id: d.id as string,
        title: (d.title as string) ?? '',
        decisionType: (d.decisionType as string) ?? 'unknown',
        madeAt: (d.madeAt as string) ?? '',
      }));
  }

  private mapTopics(value: unknown): RelationshipTopic[] {
    return this.asRecords(value)
      .slice(0, MAX_LIST_ITEMS)
      .map((t) => ({
        id: t.id as string,
        name: (t.name as string) ?? '',
      }));
  }

  private mapTasks(value: unknown): RelationshipTask[] {
    return this.asRecords(value)
      .slice(0, MAX_LIST_ITEMS)
      .map((t) => ({
        id: t.id as string,
        title: (t.title as string) ?? '',
        status: (t.status as string) ?? '',
      }));
  }

  private asRecords(value: unknown): Record<string, unknown>[] {
    return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
  }

  private buildKnownContext(context: {
    sharedMeetings: RelationshipMeeting[];
    jointDecisions: RelationshipDecision[];
    openSharedTasks: RelationshipTask[];
    commonTopics: RelationshipTopic[];
    isInternalUser: boolean;
  }): string | null {
    const parts: string[] = [];

    if (context.sharedMeetings.length > 0) {
      parts.push(
        `${context.sharedMeetings.length} shared meeting${context.sharedMeetings.length === 1 ? '' : 's'}`,
      );
    }
    if (context.jointDecisions.length > 0) {
      parts.push(
        `${context.jointDecisions.length} joint decision${context.jointDecisions.length === 1 ? '' : 's'}`,
      );
    }
    if (context.openSharedTasks.length > 0) {
      parts.push(
        `${context.openSharedTasks.length} open shared task${context.openSharedTasks.length === 1 ? '' : 's'}`,
      );
    }
    if (context.commonTopics.length > 0) {
      const topicNames = context.commonTopics
        .map((topic) => topic.name)
        .filter(Boolean)
        .slice(0, 5);
      if (topicNames.length > 0) {
        parts.push(`common topics: ${topicNames.join(', ')}`);
      }
    }

    if (parts.length === 0) {
      return null;
    }

    const prefix = context.isInternalUser ? 'Internal teammate' : 'External contact';
    return `${prefix} — ${parts.join('; ')}.`;
  }

  /**
   * Active blockers and open decision requests whose source meeting was
   * attended by one of the given emails.
   */
  async getOpenProblemsForAttendees(input: {
    organizationId: string;
    attendeeEmails: string[];
  }): Promise<OpenProblem[]> {
    const emails = [
      ...new Set(
        input.attendeeEmails
          .map((email) => email.trim().toLowerCase())
          .filter((email) => email.includes('@')),
      ),
    ];
    if (emails.length === 0) {
      return [];
    }

    try {
      const attendedBy = (meetingId: ReturnType<typeof sql>) => sql`exists (
        select 1 from meeting_participants mp
        where mp.meeting_id = ${meetingId} and lower(coalesce(mp.email, '')) = any(${textArray(emails)})
      )`;
      const [blockers, decisions] = await Promise.all([
        this.drizzle.db.execute<Record<string, unknown>>(sql`
          select b.id, b.title, coalesce(nullif(b.description, ''), b.evidence_snippet, '') as detail,
            m.id as source_meeting_id, coalesce(m.title, '') as source_meeting_title
          from context_blocker_signals b
          join meetings m on m.id = b.source_id and m.organization_id = b.organization_id
          where b.organization_id = ${input.organizationId}
            and b.status = 'ACTIVE'
            and ${attendedBy(sql`m.id`)}
          limit 8
        `),
        this.drizzle.db.execute<Record<string, unknown>>(sql`
          select r.id, r.title, coalesce(nullif(r.question, ''), r.title, '') as detail,
            m.id as source_meeting_id, coalesce(m.title, '') as source_meeting_title
          from context_decision_requests r
          join meetings m on m.id = r.source_meeting_id and m.organization_id = r.organization_id
          where r.organization_id = ${input.organizationId}
            and r.status = 'OPEN'
            and ${attendedBy(sql`m.id`)}
          limit 8
        `),
      ]);

      const mapRows = (rows: Record<string, unknown>[], kind: OpenProblem['kind']): OpenProblem[] =>
        rows
          .map((row) => ({
            kind,
            id: String(row.id ?? ''),
            title: String(row.title ?? ''),
            detail: String(row.detail ?? ''),
            sourceMeetingId: row.source_meeting_id ? String(row.source_meeting_id) : null,
            sourceMeetingTitle: row.source_meeting_title ? String(row.source_meeting_title) : null,
          }))
          .filter((problem) => problem.id.length > 0);

      return [...mapRows(blockers.rows, 'blocker'), ...mapRows(decisions.rows, 'decision_request')];
    } catch (error) {
      this.logger.warn(
        `Open-problem lookup failed for org=${input.organizationId}`,
        error,
      );
      return [];
    }
  }
}
