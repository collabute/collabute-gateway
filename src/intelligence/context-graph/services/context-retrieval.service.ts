import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import { contextSuggestionOutcomes } from '@/database/schema/context-memory';
import { isoString, toNumber } from '../context-sql';
import {
  ContextStoreService,
  type DecisionContext,
  type MeetingContext,
  type TaskContext,
  type TopicContext,
} from './context-store.service';

export type { DecisionContext, MeetingContext, TaskContext, TopicContext };

export interface ContextQuery {
  query: string;
  embedding: number[];
  userId: string;
  organizationId: string;
  contextTypes?: ('meeting' | 'decision' | 'task' | 'topic')[];
  timeWindowDays?: number;
  maxResults?: number;
  maxHops?: number;
}

export interface ContextRelationship {
  type: string;
  sourceId: string;
  targetId: string;
  properties?: Record<string, unknown>;
}

export interface RetrievedContext {
  meetings: MeetingContext[];
  decisions: DecisionContext[];
  tasks: TaskContext[];
  topics: TopicContext[];
  relationships: ContextRelationship[];
  totalScore: number;
}

export interface SuggestionOutcomeContext {
  suggestionType: string;
  suggestionTitle: string;
  action: 'approved' | 'rejected' | 'modified';
  modifications?: string[];
}

export interface UserSuggestionPreferences {
  priorityBias?: 'increase' | 'decrease';
  prefersVerbStartTitles?: boolean;
  averageModificationRate?: number;
}

export interface SuggestionContext {
  recentDecisions: DecisionContext[];
  pastOutcomes: SuggestionOutcomeContext[];
  userPreferences: UserSuggestionPreferences;
}

export interface ExistingDecision {
  id: string;
  title: string;
  description: string;
  decisionType: string;
  sourceType: string;
  sourceId?: string;
  madeAt: string;
}

export interface TeamMemberAssignmentContext {
  userId: string;
  name: string;
  email: string | null;
  assignedTaskCount: number;
  completedSimilarTasks: number;
  meetingParticipation: number;
  recentDecisionCount: number;
  topicExpertiseScore: number;
}

export interface UserContext {
  recentMeetings: MeetingContext[];
  pendingTasks: TaskContext[];
  recentDecisions: DecisionContext[];
  frequentTopics: TopicContext[];
}

/**
 * Context for internal callers (meeting, task and communication services):
 * related meetings, decisions, tasks and topics for a query, a user's recent
 * context, suggestion history and assignee signals. Reads Postgres through
 * ContextStoreService.
 */
@Injectable()
export class ContextRetrievalService {
  private readonly logger = new Logger(ContextRetrievalService.name);

  constructor(
    private readonly store: ContextStoreService,
    private readonly drizzle: DrizzleService,
  ) {}

  /** Meetings and decisions closest to the query, plus what hangs off those meetings. */
  async retrieveContext(query: ContextQuery): Promise<RetrievedContext> {
    const maxResults = query.maxResults ?? 10;
    const access = {
      userId: query.userId,
      organizationId: query.organizationId,
    };
    try {
      const [meetings, semanticDecisions] = await Promise.all([
        this.store.semanticMeetings({
          access,
          embedding: query.embedding,
          limit: maxResults,
        }),
        this.store.semanticDecisions({
          access,
          embedding: query.embedding,
          limit: maxResults,
        }),
      ]);
      const meetingIds = meetings.map((meeting) => meeting.id);
      const [meetingDecisionRows, taskRows, topicsByMeeting, participants] = await Promise.all([
        this.store.decisionsForMeetings(query.organizationId, meetingIds),
        this.store.tasksForMeetings(query.organizationId, meetingIds),
        this.store.topicsForMeetings(meetingIds),
        this.store.participantsForMeetings(meetingIds),
      ]);

      const decisions = new Map(semanticDecisions.map((decision) => [decision.id, decision]));
      for (const row of meetingDecisionRows) {
        const id = String(row.id);
        if (decisions.has(id)) continue;
        decisions.set(id, {
          id,
          title: String(row.title ?? ''),
          description: String(row.description ?? ''),
          decisionType: String(row.decision_type ?? 'unknown'),
          confidence: toNumber(row.confidence, 0.5),
          status: String(row.status ?? 'ACTIVE'),
          madeAt: isoString(row.made_at),
          relevanceScore: 0.5,
        });
      }

      const topics = new Map<string, TopicContext>();
      for (const list of topicsByMeeting.values()) {
        for (const topic of list) {
          if (!topics.has(topic.name.toLowerCase())) {
            topics.set(topic.name.toLowerCase(), {
              ...topic,
              relevanceScore: 0.3,
            });
          }
        }
      }

      const byScore = <T extends { relevanceScore: number }>(a: T, b: T) =>
        b.relevanceScore - a.relevanceScore;
      return {
        meetings: meetings
          .map((meeting) => ({
            ...meeting,
            participants: participants.get(meeting.id),
          }))
          .sort(byScore)
          .slice(0, maxResults),
        decisions: [...decisions.values()].sort(byScore).slice(0, maxResults),
        tasks: taskRows.slice(0, maxResults).map((row) => ({
          id: String(row.id),
          title: String(row.title ?? ''),
          status: String(row.status ?? ''),
          priority: String(row.priority ?? 'MEDIUM'),
          relevanceScore: 0.4,
        })),
        topics: [...topics.values()].slice(0, 5),
        relationships: [],
        totalScore:
          meetings.reduce((sum, meeting) => sum + meeting.relevanceScore, 0) +
          semanticDecisions.reduce((sum, decision) => sum + decision.relevanceScore, 0),
      };
    } catch (error) {
      this.logger.error('Failed to retrieve context', error);
      return {
        meetings: [],
        decisions: [],
        tasks: [],
        topics: [],
        relationships: [],
        totalScore: 0,
      };
    }
  }

  async getUserContext(userId: string, organizationId: string): Promise<UserContext> {
    const access = { userId, organizationId };
    try {
      const [recentMeetings, pendingTasks, recentDecisions, frequentTopics] = await Promise.all([
        this.store.recentMeetings({ access, limit: 5, attendedOnly: true }),
        this.store.userTasks(userId, organizationId, 10),
        this.store.userDecisions(userId, organizationId, 5),
        this.store.topTopics({ access, limit: 5, attendedOnly: true }),
      ]);
      return {
        recentMeetings: recentMeetings.map((meeting) => ({
          ...meeting,
          relevanceScore: 1,
        })),
        pendingTasks: pendingTasks.map((task) => ({
          ...task,
          relevanceScore: 1,
        })),
        recentDecisions,
        frequentTopics: frequentTopics.map((topic) => ({
          ...topic,
          relevanceScore: 1,
        })),
      };
    } catch (error) {
      this.logger.error('Failed to get user context', error);
      return {
        recentMeetings: [],
        pendingTasks: [],
        recentDecisions: [],
        frequentTopics: [],
      };
    }
  }

  async getSuggestionContext(
    userId: string,
    organizationId: string,
    _meetingId: string,
  ): Promise<SuggestionContext> {
    try {
      const outcomeScope = and(
        eq(contextSuggestionOutcomes.userId, userId),
        eq(contextSuggestionOutcomes.organizationId, organizationId),
      );
      const [recentDecisions, outcomes, [rates]] = await Promise.all([
        this.store.organizationDecisions({
          organizationId,
          days: 30,
          limit: 10,
        }),
        this.drizzle.db
          .select()
          .from(contextSuggestionOutcomes)
          .where(outcomeScope)
          .orderBy(desc(contextSuggestionOutcomes.createdAt))
          .limit(20),
        this.drizzle.db
          .select({
            total: sql<number>`count(*)::int`,
            priority: sql<number>`count(*) filter (where ${contextSuggestionOutcomes.priorityModified})::int`,
            title: sql<number>`count(*) filter (where ${contextSuggestionOutcomes.titleModified})::int`,
          })
          .from(contextSuggestionOutcomes)
          .where(outcomeScope),
      ]);

      const total = rates?.total ?? 0;
      const priorityModRate = total > 0 ? rates.priority / total : 0;
      const titleModRate = total > 0 ? rates.title / total : 0;
      const userPreferences: UserSuggestionPreferences = {
        ...(priorityModRate > 0.3 ? { priorityBias: 'increase' as const } : {}),
        ...(titleModRate > 0.5 ? { prefersVerbStartTitles: true } : {}),
        averageModificationRate: (priorityModRate + titleModRate) / 2,
      };

      return {
        recentDecisions: recentDecisions.map((decision) => ({
          ...decision,
          relevanceScore: 1,
        })),
        pastOutcomes: outcomes.map((outcome) => {
          const modifications = [
            outcome.titleModified && 'title',
            outcome.priorityModified && 'priority',
            outcome.dueDateModified && 'dueDate',
            outcome.assigneeModified && 'assignee',
          ].filter((value): value is string => Boolean(value));
          return {
            suggestionType: outcome.suggestionType || 'task',
            suggestionTitle: outcome.suggestionTitle || '',
            action:
              modifications.length > 0
                ? ('modified' as const)
                : (outcome.action as SuggestionOutcomeContext['action']) || 'approved',
            modifications: modifications.length > 0 ? modifications : undefined,
          };
        }),
        userPreferences,
      };
    } catch (error) {
      this.logger.error('Failed to get suggestion context', error);
      return { recentDecisions: [], pastOutcomes: [], userPreferences: {} };
    }
  }

  /** Workload and activity per organization member, for the auto-assign model. */
  async getAutoAssignContext(
    organizationId: string,
    _taskEmbedding: number[] | null,
  ): Promise<TeamMemberAssignmentContext[]> {
    try {
      const result = await this.drizzle.db.execute<Record<string, unknown>>(sql`
        select u.id as user_id, u.name, u.email,
          (select count(*) from tasks tk join meetings m on m.id = tk.meeting_id
            where m.organization_id = ${organizationId} and tk.assignee_id = u.id
              and tk.status::text in ('PENDING', 'IN_PROGRESS'))::int as assigned,
          (select count(*) from tasks tk join meetings m on m.id = tk.meeting_id
            where m.organization_id = ${organizationId} and tk.assignee_id = u.id
              and tk.status::text = 'COMPLETED')::int as completed,
          (select count(distinct m.id) from meetings m
            where m.organization_id = ${organizationId}
              and (m.created_by = u.id or exists (
                select 1 from meeting_participants mp
                where mp.meeting_id = m.id and mp.matched_user_id = u.id))
              and coalesce(m.actual_start, m.scheduled_start, m.created_at)
                > now() - interval '30 days')::int as meetings,
          (select count(*) from context_decisions d
            where d.organization_id = ${organizationId} and d.made_by_user_id = u.id
              and d.made_at > now() - interval '30 days')::int as decisions
        from member mb
        join "user" u on u.id = mb.user_id
        where mb.organization_id = ${organizationId}
        order by assigned asc, completed desc
      `);
      return result.rows.map((row) => {
        const email = typeof row.email === 'string' ? row.email.trim() : '';
        return {
          userId: String(row.user_id),
          name: (row.name as string | null) ?? 'Unknown',
          email: email || null,
          assignedTaskCount: toNumber(row.assigned),
          completedSimilarTasks: toNumber(row.completed),
          meetingParticipation: toNumber(row.meetings),
          recentDecisionCount: toNumber(row.decisions),
          topicExpertiseScore: 0,
        };
      });
    } catch (error) {
      this.logger.error('Failed to get auto-assign context', error);
      return [];
    }
  }

  async getExistingDecisions(
    organizationId: string,
    timeWindowDays: number,
    limit: number,
  ): Promise<ExistingDecision[]> {
    try {
      const decisions = await this.store.organizationDecisions({
        organizationId,
        days: timeWindowDays,
        limit,
      });
      return decisions.map((decision) => ({
        id: decision.id,
        title: decision.title,
        description: decision.description,
        decisionType: decision.decisionType,
        sourceType: decision.sourceType ?? 'unknown',
        ...(decision.sourceId ? { sourceId: decision.sourceId } : {}),
        madeAt: decision.madeAt,
      }));
    } catch (error) {
      this.logger.error('Failed to get existing decisions', error);
      return [];
    }
  }
}
