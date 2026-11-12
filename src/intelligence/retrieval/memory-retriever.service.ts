import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { isoString, toNumber, vectorParam } from '@/intelligence/context-graph/context-sql';
import { ContextStoreService } from '@/intelligence/context-graph/services/context-store.service';
import { AuthScopeService } from './auth-scope.service';
import { buildMeetingAccessCondition } from './meeting-access-condition';
import type {
  CandidateNode,
  MeetingConnectionsResponse,
  RetrievalContextScope,
  RetrievalEdge,
  RetrievalItemType,
  RetrievalNode,
  RetrievalPath,
} from './retrieval.types';

type Filters = { types?: RetrievalItemType[]; since?: string; until?: string };

/**
 * Candidates for memory search and the meeting "Connections" panel: meetings,
 * decisions, topics, tasks and feedback, read from Postgres. Meetings are
 * limited to the ones the user can see.
 */
@Injectable()
export class MemoryRetrieverService {
  private readonly logger = new Logger(MemoryRetrieverService.name);

  constructor(
    private readonly drizzle: DrizzleService,
    private readonly store: ContextStoreService,
    private readonly authScope: AuthScopeService,
  ) {}

  async retrieveCandidates(input: {
    organizationId: string;
    userId: string;
    contextScope: RetrievalContextScope;
    meetingId?: string;
    embedding?: number[];
    topKRaw: number;
    query: string;
    accessibleMeetingIds: string[];
    filters?: Filters;
  }): Promise<CandidateNode[]> {
    const vectorCandidates = input.embedding?.length
      ? await this.vectorCandidates({
          organizationId: input.organizationId,
          userId: input.userId,
          embedding: input.embedding,
          topKRaw: input.topKRaw,
        })
      : [];

    const meetingNeighborhood =
      input.contextScope === 'meeting' && input.meetingId
        ? await this.meetingNeighborhoodCandidates(input.organizationId, input.meetingId)
        : [];

    const merged = this.dedupeCandidates([...vectorCandidates, ...meetingNeighborhood]);
    return this.applyCandidateFilters(merged, input.filters);
  }

  async retrieveFallbackCandidates(input: {
    organizationId: string;
    userId: string;
    query: string;
    limit: number;
    accessibleMeetingIds: string[];
    filters?: Filters;
  }): Promise<CandidateNode[]> {
    const fullText = await this.lexicalCandidates(input);
    return this.applyCandidateFilters(fullText, input.filters).slice(0, input.limit);
  }

  /**
   * What a meeting connects to: its decisions, topics and tasks, and other
   * meetings the user can see that discussed the same topics.
   */
  async getMeetingConnections(input: {
    organizationId: string;
    userId: string;
    meetingId: string;
    limit: number;
  }): Promise<MeetingConnectionsResponse | null> {
    const meeting = await this.authScope.getMeetingBasicsForConnections(
      input.meetingId,
      input.organizationId,
    );
    if (!meeting) return null;

    const [decisionRows, topicsByMeeting, taskRows] = await Promise.all([
      this.store.decisionsForMeetings(input.organizationId, [input.meetingId]),
      this.store.topicsForMeetings([input.meetingId]),
      this.store.tasksForMeetings(input.organizationId, [input.meetingId]),
    ]);
    const topics = topicsByMeeting.get(input.meetingId) ?? [];
    const related = await this.meetingsSharingTopics({
      organizationId: input.organizationId,
      userId: input.userId,
      meetingId: input.meetingId,
      topicNames: topics.map((topic) => topic.name),
      limit: input.limit,
    });

    const nodes: RetrievalNode[] = [];
    const edges: RetrievalEdge[] = [];
    const paths: RetrievalPath[] = [];
    const link = (
      node: RetrievalNode,
      path: string[],
      relation: string[],
      from: string,
      to: string,
    ) => {
      nodes.push(node);
      edges.push({
        from,
        to,
        type: relation[relation.length - 1],
        weight: 1,
        pathIndex: edges.length,
      });
      paths.push({
        nodeIds: path,
        relationPath: relation,
        score: node.score,
        whySelected: 'Connected to meeting neighborhood',
      });
    };

    for (const row of decisionRows) {
      const id = String(row.id);
      link(
        {
          id,
          type: 'decision',
          title: String(row.title ?? 'Untitled'),
          textSnippet: String(row.description ?? ''),
          score: toNumber(row.confidence, 0.5),
          source: 'graph_memory',
          date: isoString(row.made_at),
        },
        [input.meetingId, id],
        ['MADE_DURING'],
        id,
        input.meetingId,
      );
    }
    for (const topic of topics) {
      link(
        {
          id: topic.id,
          type: 'topic',
          title: topic.name,
          textSnippet: topic.description ?? '',
          score: 0.5,
          source: 'graph_memory',
          date: meeting.date ?? '',
        },
        [input.meetingId, topic.id],
        ['DISCUSSED'],
        input.meetingId,
        topic.id,
      );
    }
    for (const row of taskRows) {
      const id = String(row.id);
      link(
        {
          id,
          type: 'task',
          title: String(row.title ?? 'Untitled'),
          textSnippet: '',
          score: 0.4,
          source: 'task_service',
          date: isoString(row.created_at),
        },
        [input.meetingId, id],
        ['CREATED_FROM'],
        id,
        input.meetingId,
      );
    }
    for (const other of related) {
      const topic = topics.find((t) => t.name.toLowerCase() === other.topicKey);
      if (!topic) continue;
      link(
        {
          id: other.id,
          type: 'meeting',
          title: other.title,
          textSnippet: other.summary ?? '',
          score: 0.3,
          source: 'graph_memory',
          date: other.date,
        },
        [input.meetingId, topic.id, other.id],
        ['DISCUSSED', 'DISCUSSED'],
        other.id,
        topic.id,
      );
    }

    const limitedNodes = nodes.slice(0, input.limit);
    const maxScore = limitedNodes.length > 0 ? Math.max(...limitedNodes.map((n) => n.score)) : 0;
    return {
      meeting,
      nodes: limitedNodes,
      edges: edges.slice(0, input.limit * 4),
      paths: paths.slice(0, input.limit),
      summary: {
        totalNodes: limitedNodes.length,
        totalEdges: Math.min(edges.length, input.limit * 4),
        maxScore,
        generatedAt: new Date().toISOString(),
      },
    };
  }

  private async meetingsSharingTopics(input: {
    organizationId: string;
    userId: string;
    meetingId: string;
    topicNames: string[];
    limit: number;
  }): Promise<
    Array<{
      id: string;
      title: string;
      summary?: string;
      date: string;
      topicKey: string;
    }>
  > {
    if (input.topicNames.length === 0) return [];
    const keys = [...new Set(input.topicNames.map((name) => name.toLowerCase()))];
    const access = {
      userId: input.userId,
      organizationId: input.organizationId,
    };
    const result = await this.drizzle.db.execute<Record<string, unknown>>(sql`
      select distinct on (meetings.id) meetings.id, meetings.title,
        lower(topic->>'name') as topic_key,
        coalesce(meetings.actual_start, meetings.scheduled_start, meetings.created_at) as start_time
      from meetings
      join transcriptions t on t.meeting_id = meetings.id
      join meeting_summaries ms on ms.transcription_id = t.id
      cross join lateral jsonb_array_elements(
        case when jsonb_typeof(ms.topics) = 'array' then ms.topics else '[]'::jsonb end
      ) as topic
      where meetings.id <> ${input.meetingId}
        and lower(topic->>'name') in (${sql.join(
          keys.map((key) => sql`${key}`),
          sql`, `,
        )})
        and ${buildMeetingAccessCondition(access)}
      order by meetings.id, start_time desc
      limit ${input.limit}
    `);
    return result.rows.map((row) => ({
      id: String(row.id),
      title: String(row.title ?? 'Untitled Meeting'),
      date: isoString(row.start_time),
      topicKey: String(row.topic_key),
    }));
  }

  private async vectorCandidates(input: {
    organizationId: string;
    userId: string;
    embedding: number[];
    topKRaw: number;
  }): Promise<CandidateNode[]> {
    const access = {
      userId: input.userId,
      organizationId: input.organizationId,
    };
    const limit = Math.max(5, Math.min(20, input.topKRaw));
    try {
      const [meetings, decisions, feedback] = await Promise.all([
        this.store.semanticMeetings({
          access,
          embedding: input.embedding,
          limit,
        }),
        this.store.semanticDecisions({
          access,
          embedding: input.embedding,
          limit,
        }),
        this.drizzle.db.execute<Record<string, unknown>>(sql`
          select id, title, content, coalesce(submitted_at, created_at) as date,
            1 - (embedding <=> ${vectorParam(input.embedding)}) as score
          from feedback_items
          where organization_id = ${input.organizationId} and embedding is not null
          order by embedding <=> ${vectorParam(input.embedding)}
          limit ${limit}
        `),
      ]);

      const candidates: CandidateNode[] = [
        ...meetings.map((meeting) => ({
          id: meeting.id,
          type: 'meeting' as const,
          title: meeting.title,
          textSnippet: meeting.summary ?? '',
          source: 'graph_memory' as const,
          date: meeting.startTime,
          semanticScore: meeting.relevanceScore,
          relationDistance: 2,
          sourceConfidence: 0.9,
        })),
        ...decisions.map((decision) => ({
          id: decision.id,
          type: 'decision' as const,
          title: decision.title,
          textSnippet: decision.description,
          source: 'graph_memory' as const,
          date: decision.madeAt,
          semanticScore: decision.relevanceScore,
          relationDistance: 2,
          sourceConfidence: 0.9,
        })),
        ...feedback.rows.map((row) => ({
          id: String(row.id),
          type: 'feedback' as const,
          title: String(row.title ?? 'Untitled'),
          textSnippet: String(row.content ?? '').slice(0, 500),
          source: 'feedback_store' as const,
          date: isoString(row.date),
          semanticScore: toNumber(row.score),
          relationDistance: 2,
          sourceConfidence: 0.75,
        })),
      ];
      return candidates.sort((a, b) => b.semanticScore - a.semanticScore).slice(0, input.topKRaw);
    } catch (error) {
      this.logger.warn('Vector candidate query failed', error);
      return [];
    }
  }

  private async meetingNeighborhoodCandidates(
    organizationId: string,
    meetingId: string,
  ): Promise<CandidateNode[]> {
    try {
      const [decisionRows, topicsByMeeting, taskRows] = await Promise.all([
        this.store.decisionsForMeetings(organizationId, [meetingId]),
        this.store.topicsForMeetings([meetingId]),
        this.store.tasksForMeetings(organizationId, [meetingId]),
      ]);
      const neighbor = (
        relationType: string,
        node: Pick<CandidateNode, 'id' | 'type' | 'title' | 'textSnippet' | 'source' | 'date'>,
      ): CandidateNode => ({
        ...node,
        semanticScore: 0.5,
        relationDistance: 1,
        sourceConfidence: 0.8,
        relationPath: [relationType],
        whySelected: `Connected to meeting by ${relationType}`,
      });
      return [
        ...decisionRows.map((row) =>
          neighbor('MADE_DURING', {
            id: String(row.id),
            type: 'decision',
            title: String(row.title ?? 'Untitled'),
            textSnippet: String(row.description ?? ''),
            source: 'graph_memory',
            date: isoString(row.made_at),
          }),
        ),
        ...(topicsByMeeting.get(meetingId) ?? []).map((topic) =>
          neighbor('DISCUSSED', {
            id: topic.id,
            type: 'topic',
            title: topic.name,
            textSnippet: topic.description ?? '',
            source: 'graph_memory',
            date: '',
          }),
        ),
        ...taskRows.map((row) =>
          neighbor('CREATED_FROM', {
            id: String(row.id),
            type: 'task',
            title: String(row.title ?? 'Untitled'),
            textSnippet: '',
            source: 'task_service',
            date: isoString(row.created_at),
          }),
        ),
      ].slice(0, 40);
    } catch (error) {
      this.logger.warn('Meeting neighborhood query failed', error);
      return [];
    }
  }

  /** Substring matches on meeting, decision and feedback text. */
  private async lexicalCandidates(input: {
    organizationId: string;
    userId: string;
    query: string;
    limit: number;
  }): Promise<CandidateNode[]> {
    const query = input.query.trim();
    if (!query) return [];
    const pattern = `%${query.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    const access = {
      userId: input.userId,
      organizationId: input.organizationId,
    };
    try {
      const result = await this.drizzle.db.execute<Record<string, unknown>>(sql`
        (
          select meetings.id, 'meeting' as type, coalesce(meetings.title, 'Untitled Meeting') as title,
            '' as snippet,
            coalesce(meetings.actual_start, meetings.scheduled_start, meetings.created_at) as date
          from meetings
          where ${buildMeetingAccessCondition(access)}
            and meetings.title ilike ${pattern}
          limit ${input.limit}
        )
        union all
        (
          select d.id, 'decision', d.title, d.description, d.made_at
          from context_decisions d
          where d.organization_id = ${input.organizationId}
            and (d.title ilike ${pattern} or d.description ilike ${pattern})
            and (
              d.source_type in ('slack', 'manual')
              or exists (
                select 1 from meetings
                where meetings.id = d.source_id
                  and ${buildMeetingAccessCondition(access)}
              )
            )
          limit ${input.limit}
        )
        union all
        (
          select f.id, 'feedback', f.title, left(f.content, 500), coalesce(f.submitted_at, f.created_at)
          from feedback_items f
          where f.organization_id = ${input.organizationId}
            and (f.title ilike ${pattern} or f.content ilike ${pattern})
          limit ${input.limit}
        )
      `);
      return result.rows.map((row) => ({
        id: String(row.id),
        type: String(row.type) as RetrievalItemType,
        title: String(row.title ?? 'Untitled'),
        textSnippet: String(row.snippet ?? ''),
        source: row.type === 'feedback' ? 'feedback_store' : 'graph_memory',
        date: isoString(row.date),
        semanticScore: 0.45,
        relationDistance: 3,
        sourceConfidence: 0.55,
        whySelected: 'Lexical fallback match',
      }));
    } catch (error) {
      this.logger.warn('Lexical candidate query failed', error);
      return [];
    }
  }

  private dedupeCandidates(candidates: CandidateNode[]): CandidateNode[] {
    const map = new Map<string, CandidateNode>();

    for (const candidate of candidates) {
      const key = `${candidate.type}:${candidate.id}`;
      const existing = map.get(key);
      if (!existing || candidate.semanticScore > existing.semanticScore) {
        map.set(key, candidate);
      }
    }

    return Array.from(map.values());
  }

  private applyCandidateFilters(candidates: CandidateNode[], filters?: Filters): CandidateNode[] {
    if (!filters) {
      return candidates;
    }

    const since = filters.since ? Date.parse(filters.since) : Number.NEGATIVE_INFINITY;
    const until = filters.until ? Date.parse(filters.until) : Number.POSITIVE_INFINITY;

    return candidates.filter((candidate) => {
      if (filters.types && filters.types.length > 0 && !filters.types.includes(candidate.type)) {
        return false;
      }

      if (candidate.date) {
        const parsed = Date.parse(candidate.date);
        if (!Number.isNaN(parsed) && (parsed < since || parsed > until)) {
          return false;
        }
      }

      return true;
    });
  }
}
