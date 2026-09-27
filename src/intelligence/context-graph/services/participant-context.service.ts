import { Injectable, Logger } from '@nestjs/common';
import { GraphDbService, graphInt } from '../graph-db.service';
import { GraphRAGService } from './graph-rag.service';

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
 * Owns the participant-entity layer of the context graph used by the
 * pre-meeting briefings feature. Persons are modelled as first-class nodes
 * (internal + external), keyed by normalized email per organization, linked to
 * the internal User when the email matches, and connected to past Meetings /
 * CalendarEvents. Provides the idempotent upsert path and the relationship
 * traversal that grounds the briefing.
 */
@Injectable()
export class ParticipantContextService {
  private readonly logger = new Logger(ParticipantContextService.name);

  constructor(
    private readonly graphDb: GraphDbService,
    private readonly graphRAG: GraphRAGService,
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
   * Idempotent upsert of participant Person nodes. Re-running never duplicates
   * (MERGE on the derived key). Links Person→User when the email matches a User
   * in the same org. When meetingId is provided, creates the participation edge:
   * ATTENDED→Meeting (meeting_transcript) or INVITED_TO→CalendarEvent (calendar).
   */
  async upsertParticipants(input: UpsertParticipantsInput): Promise<UpsertParticipantsResult> {
    if (!this.graphDb.isAvailable()) {
      this.logger.warn('Context graph not available - skipping participant upsert');
      return { upserted: 0, linkedToUsers: 0 };
    }

    const prepared = input.participants
      .map((participant) => this.prepareParticipant(participant, input.organizationId))
      .filter((participant): participant is PreparedParticipant => participant !== null);

    if (prepared.length === 0) {
      return { upserted: 0, linkedToUsers: 0 };
    }

    const now = new Date().toISOString();
    const rows = prepared.map((participant) => ({
      key: participant.key,
      email: participant.email,
      name: participant.name,
      emptyEmail: participant.emptyEmail,
      now,
    }));

    // Upsert Person nodes + link to internal Users (idempotent).
    const upsertResult = await this.graphDb.runWriteQuery(
      `
      UNWIND $rows AS row
      MERGE (p:Person {key: row.key})
      ON CREATE SET
        p.firstSeenAt = row.now,
        p.source = $source
      SET
        p.lastSeenAt = row.now,
        p.organizationId = $orgId,
        p.email = row.email,
        p.emptyEmail = row.emptyEmail,
        // Prefer the longest non-empty name; never overwrite a good name with empty.
        p.name = CASE
          WHEN row.name IS NULL OR row.name = '' THEN p.name
          WHEN p.name IS NULL OR p.name = '' THEN row.name
          WHEN size(row.name) > size(coalesce(p.name, '')) THEN row.name
          ELSE p.name
        END

      WITH p, row
      OPTIONAL MATCH (u:User)
      WHERE row.emptyEmail = false
        AND row.email <> ''
        AND toLower(coalesce(u.email, '')) = row.email
        AND (u.organizationId = $orgId OR exists((u)-[:MEMBER_OF]->(:Organization {id: $orgId})))
      FOREACH (_ IN CASE WHEN u IS NULL THEN [] ELSE [1] END |
        MERGE (p)-[:IS_USER]->(u)
      )

      RETURN
        count(DISTINCT p) AS upserted,
        count(DISTINCT CASE WHEN u IS NOT NULL THEN p END) AS linkedToUsers
      `,
      { rows, orgId: input.organizationId, source: input.source },
    );

    const record = upsertResult.records[0]?.toObject() ?? {};
    const result: UpsertParticipantsResult = {
      upserted: this.toInt(record.upserted),
      linkedToUsers: this.toInt(record.linkedToUsers),
    };

    // Create participation edges to the meeting/event when provided.
    if (input.meetingId) {
      const keys = prepared.map((participant) => participant.key);

      if (input.source === 'meeting_transcript') {
        await this.graphDb.runWriteQuery(
          `
          MERGE (m:Meeting {id: $meetingId})
          ON CREATE SET m.organizationId = $orgId
          WITH m
          UNWIND $keys AS key
          MATCH (p:Person {key: key})
          MERGE (p)-[:ATTENDED]->(m)
          `,
          { meetingId: input.meetingId, orgId: input.organizationId, keys },
        );
      } else {
        await this.graphDb.runWriteQuery(
          `
          MERGE (ce:CalendarEvent {id: $meetingId})
          SET ce.organizationId = $orgId
          WITH ce
          UNWIND $keys AS key
          MATCH (p:Person {key: key})
          MERGE (p)-[:INVITED_TO]->(ce)
          `,
          { meetingId: input.meetingId, orgId: input.organizationId, keys },
        );
      }
    }

    this.logger.debug(
      `Upserted ${result.upserted} participants (${result.linkedToUsers} linked to users) ` +
        `for org=${input.organizationId} source=${input.source}`,
    );

    return result;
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
    const context = await this.graphRAG.getUserContext(userId, organizationId);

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

    if (!prepared || !this.graphDb.isAvailable()) {
      return empty;
    }

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (me:User {id: $userId})
        OPTIONAL MATCH (p:Person {key: $personKey})
        OPTIONAL MATCH (p)-[:IS_USER]->(pu:User)
        WITH me, p, pu, (pu IS NOT NULL) AS isInternal

        OPTIONAL MATCH (me)-[:ATTENDED]->(sm:Meeting)<-[:ATTENDED]-(p)
          WHERE sm.organizationId = $orgId
        OPTIONAL MATCH (dec:Decision)-[:MADE_DURING]->(sm)
        OPTIONAL MATCH (sm)-[:DISCUSSED]->(top:Topic)
        WITH me, pu, isInternal,
          collect(DISTINCT sm) AS sharedMeetings,
          collect(DISTINCT dec) AS jointDecisions,
          collect(DISTINCT top) AS commonTopics

        OPTIONAL MATCH (me)-[:ASSIGNED_TO|CREATED]->(tk:Task)<-[:ASSIGNED_TO|CREATED]-(pu)
          WHERE tk.organizationId = $orgId
            AND tk.status IN ['TODO', 'IN_PROGRESS', 'IN_REVIEW']
        WITH isInternal, sharedMeetings, jointDecisions, commonTopics,
          collect(DISTINCT tk) AS openSharedTasks

        RETURN
          isInternal AS isInternalUser,
          [m IN sharedMeetings | properties(m)] AS sharedMeetings,
          [d IN jointDecisions | properties(d)] AS jointDecisions,
          [t IN commonTopics | properties(t)] AS commonTopics,
          [t IN openSharedTasks | properties(t)] AS openSharedTasks
        LIMIT $limit
        `,
        {
          userId: input.userId,
          orgId: input.organizationId,
          personKey: prepared.key,
          limit: graphInt(1),
        },
      );

      const record = result.records[0]?.toObject();
      if (!record) {
        return empty;
      }

      const isInternalUser = Boolean(record.isInternalUser);
      const sharedMeetings = this.mapMeetings(record.sharedMeetings);
      const jointDecisions = this.mapDecisions(record.jointDecisions);
      const commonTopics = this.mapTopics(record.commonTopics);
      const openSharedTasks = this.mapTasks(record.openSharedTasks);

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

  private mapMeetings(value: unknown): RelationshipMeeting[] {
    return this.asRecords(value)
      .slice(0, MAX_LIST_ITEMS)
      .map((m) => ({
        id: m.id as string,
        title: (m.title as string) ?? '',
        startTime: (m.startTime as string) ?? '',
        ...(m.summary ? { summary: m.summary as string } : {}),
      }));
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
   * attended by one of the given emails. Empty when the graph is unavailable.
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
    if (emails.length === 0 || !this.graphDb.isAvailable()) {
      return [];
    }

    try {
      const [blockers, decisions] = await Promise.all([
        this.graphDb.runQuery(
          `
          MATCH (b:BlockerSignal {organizationId: $orgId})
          WHERE coalesce(b.status, 'ACTIVE') = 'ACTIVE'
          MATCH (b)-[:BLOCKS]->(m:Meeting)
          MATCH (p:Person)-[:ATTENDED]->(m)
          WHERE toLower(coalesce(p.email, '')) IN $emails
          RETURN DISTINCT
            b.id AS id,
            coalesce(b.title, 'Blocker') AS title,
            coalesce(b.description, b.evidenceSnippet, '') AS detail,
            m.id AS sourceMeetingId,
            coalesce(m.title, '') AS sourceMeetingTitle
          LIMIT 8
          `,
          { orgId: input.organizationId, emails },
        ),
        this.graphDb.runQuery(
          `
          MATCH (r:DecisionRequest {organizationId: $orgId})
          WHERE coalesce(r.status, 'OPEN') = 'OPEN'
          MATCH (r)-[:RAISED_IN]->(m:Meeting)
          MATCH (p:Person)-[:ATTENDED]->(m)
          WHERE toLower(coalesce(p.email, '')) IN $emails
          RETURN DISTINCT
            r.id AS id,
            coalesce(r.title, 'Decision needed') AS title,
            coalesce(r.question, r.description, r.title, '') AS detail,
            m.id AS sourceMeetingId,
            coalesce(m.title, '') AS sourceMeetingTitle
          LIMIT 8
          `,
          { orgId: input.organizationId, emails },
        ),
      ]);

      const mapRows = (
        records: Array<{ toObject: () => Record<string, unknown> }>,
        kind: OpenProblem['kind'],
      ): OpenProblem[] =>
        records.map((record) => {
          const row = record.toObject();
          return {
            kind,
            id: String(row.id ?? ''),
            title: String(row.title ?? ''),
            detail: String(row.detail ?? ''),
            sourceMeetingId: row.sourceMeetingId ? String(row.sourceMeetingId) : null,
            sourceMeetingTitle: row.sourceMeetingTitle ? String(row.sourceMeetingTitle) : null,
          };
        }).filter((problem) => problem.id.length > 0);

      return [
        ...mapRows(blockers.records, 'blocker'),
        ...mapRows(decisions.records, 'decision_request'),
      ];
    } catch (error) {
      this.logger.warn(
        `Open-problem lookup failed for org=${input.organizationId}`,
        error,
      );
      return [];
    }
  }

  /** Safely convert a graph-driver integer (number | bigint | Integer) to a JS number. */
  private toInt(value: unknown): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'bigint') return Number(value);
    if (value && typeof value === 'object' && 'toNumber' in value) {
      return (value as { toNumber: () => number }).toNumber();
    }
    return 0;
  }
}
