import { Injectable, Logger } from '@nestjs/common';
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

export interface UserContext {
  recentMeetings: MeetingContext[];
  pendingTasks: TaskContext[];
  recentDecisions: DecisionContext[];
  frequentTopics: TopicContext[];
}

/**
 * Context for internal callers: related meetings, decisions, tasks and topics
 * for a query, and a user's recent context. Reads Postgres through
 * ContextStoreService.
 */
@Injectable()
export class ContextRetrievalService {
  private readonly logger = new Logger(ContextRetrievalService.name);

  constructor(private readonly store: ContextStoreService) {}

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
}
