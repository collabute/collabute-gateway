import { Injectable, Logger } from '@nestjs/common';
import { GraphDbService, GraphRecord, graphInt } from '../graph-db.service';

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

export interface SeedNode {
  id: string;
  type: string;
  score: number;
  properties: Record<string, unknown>;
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

@Injectable()
export class GraphRAGService {
  private readonly logger = new Logger(GraphRAGService.name);

  constructor(private readonly graphDb: GraphDbService) {}

  async retrieveContext(query: ContextQuery): Promise<RetrievedContext> {
    if (!this.graphDb.isAvailable()) {
      this.logger.warn('Context graph not available - returning empty context');
      return this.emptyContext();
    }

    try {
      // Step 1: Vector similarity search for seed nodes
      const seedNodes = await this.vectorSimilaritySearch(query);

      if (seedNodes.length === 0) {
        this.logger.debug('No seed nodes found from vector search');
        return this.emptyContext();
      }

      // Step 2: Graph traversal to expand context
      const expandedContext = await this.graphTraversal(seedNodes, query);

      // Step 3: Score and rank results
      const rankedContext = this.scoreAndRank(expandedContext, query);

      return rankedContext;
    } catch (error) {
      this.logger.error('Failed to retrieve context', error);
      return this.emptyContext();
    }
  }

  private async vectorSimilaritySearch(query: ContextQuery): Promise<SeedNode[]> {
    const { embedding, organizationId, maxResults = 10 } = query;
    const k = Math.min(maxResults, 20);

    const result = await this.graphDb.runQuery(
      `
      // Search meetings by embedding similarity
      ${this.graphDb.vectorSearchClause('meeting_embedding', 'meeting', 'meetingScore')}
      WHERE meeting.organizationId = $orgId
      WITH collect({
        id: meeting.id,
        type: 'Meeting',
        score: meetingScore,
        properties: properties(meeting)
      }) AS meetings

      // Search decisions by embedding similarity
      ${this.graphDb.vectorSearchClause('decision_embedding', 'decision', 'decisionScore')}
      WHERE decision.organizationId = $orgId
      WITH meetings, collect({
        id: decision.id,
        type: 'Decision',
        score: decisionScore,
        properties: properties(decision)
      }) AS decisions

      // Search topics by embedding similarity
      ${this.graphDb.vectorSearchClause('topic_embedding', 'topic', 'topicScore')}
      WHERE topic.organizationId = $orgId
      WITH meetings + decisions + collect({
        id: topic.id,
        type: 'Topic',
        score: topicScore,
        properties: properties(topic)
      }) AS allNodes

      UNWIND allNodes AS item
      RETURN item.id AS id, item.type AS type, item.score AS score, item.properties AS properties
      ORDER BY item.score DESC
      LIMIT $limit
      `,
      {
        embedding,
        orgId: organizationId,
        k: graphInt(k),
        limit: graphInt(maxResults),
      },
    );

    return result.records.map((r: GraphRecord) => {
      const record = r.toObject();
      return {
        id: record.id as string,
        type: record.type as string,
        score: record.score as number,
        properties: record.properties as Record<string, unknown>,
      };
    });
  }

  private async graphTraversal(
    seedNodes: SeedNode[],
    query: ContextQuery,
  ): Promise<RetrievedContext> {
    const { organizationId, maxHops = 2, timeWindowDays = 30 } = query;
    const seedIds = seedNodes.map((n) => n.id);

    const result = await this.graphDb.runQuery(
      `
      UNWIND $seedIds AS seedId

      // Find meetings from seeds
      OPTIONAL MATCH (m:Meeting {organizationId: $orgId})
      WHERE m.id = seedId OR m.id IN $seedIds
      WITH collect(DISTINCT m) AS directMeetings

      // Find decisions from seeds or connected to meetings
      OPTIONAL MATCH (d:Decision {organizationId: $orgId})
      WHERE d.id IN $seedIds
      WITH directMeetings, collect(DISTINCT d) AS directDecisions

      // Find decisions made during those meetings
      UNWIND directMeetings AS meeting
      OPTIONAL MATCH (decision:Decision)-[:MADE_DURING]->(meeting)
      WITH directMeetings, directDecisions, collect(DISTINCT decision) AS meetingDecisions

      // Find tasks created from decisions
      UNWIND (directDecisions + meetingDecisions) AS dec
      OPTIONAL MATCH (task:Task)-[:CREATED_FROM]->(dec)
      WITH directMeetings, directDecisions, meetingDecisions, collect(DISTINCT task) AS relatedTasks

      // Find topics discussed in meetings
      UNWIND directMeetings AS meeting
      OPTIONAL MATCH (meeting)-[:DISCUSSED]->(topic:Topic)
      WITH directMeetings, directDecisions, meetingDecisions, relatedTasks, collect(DISTINCT topic) AS relatedTopics

      // Find users who made decisions
      UNWIND (directDecisions + meetingDecisions) AS dec
      OPTIONAL MATCH (user:User)-[:MADE]->(dec)
      WITH directMeetings, directDecisions, meetingDecisions, relatedTasks, relatedTopics, collect(DISTINCT {decision: dec.id, user: user.name}) AS decisionMakers

      // Find meeting participants
      UNWIND directMeetings AS meeting
      OPTIONAL MATCH (participant:User)-[:ATTENDED]->(meeting)
      WITH directMeetings, directDecisions, meetingDecisions, relatedTasks, relatedTopics, decisionMakers, collect(DISTINCT {meeting: meeting.id, user: participant.name}) AS participants

      RETURN
        [m IN directMeetings | properties(m)] AS meetings,
        [d IN (directDecisions + meetingDecisions) | properties(d)] AS decisions,
        [t IN relatedTasks WHERE t IS NOT NULL | properties(t)] AS tasks,
        [top IN relatedTopics WHERE top IS NOT NULL | properties(top)] AS topics,
        decisionMakers,
        participants
      `,
      {
        seedIds,
        orgId: organizationId,
        maxHops,
        timeWindowDays,
      },
    );

    if (result.records.length === 0) {
      return this.emptyContext();
    }

    const record = result.records[0].toObject();
    const meetings = (record.meetings as Record<string, unknown>[]) || [];
    const decisions = (record.decisions as Record<string, unknown>[]) || [];
    const tasks = (record.tasks as Record<string, unknown>[]) || [];
    const topics = (record.topics as Record<string, unknown>[]) || [];
    const decisionMakers = (record.decisionMakers as { decision: string; user: string }[]) || [];
    const participants = (record.participants as { meeting: string; user: string }[]) || [];

    // Build lookup maps
    const decisionMakerMap = new Map<string, string>();
    for (const dm of decisionMakers) {
      if (dm.user) decisionMakerMap.set(dm.decision, dm.user);
    }

    const participantMap = new Map<string, string[]>();
    for (const p of participants) {
      if (p.user) {
        const existing = participantMap.get(p.meeting) || [];
        existing.push(p.user);
        participantMap.set(p.meeting, existing);
      }
    }

    // Build seed score map for relevance scoring
    const seedScoreMap = new Map<string, number>();
    for (const seed of seedNodes) {
      seedScoreMap.set(seed.id, seed.score);
    }

    return {
      meetings: meetings.map((m) => ({
        id: m.id as string,
        title: m.title as string,
        summary: m.summary as string | undefined,
        startTime: m.startTime as string,
        endTime: m.endTime as string | undefined,
        relevanceScore: seedScoreMap.get(m.id as string) ?? 0.5,
        participants: participantMap.get(m.id as string),
      })),
      decisions: decisions.map((d) => ({
        id: d.id as string,
        title: d.title as string,
        description: d.description as string,
        decisionType: d.decisionType as string,
        confidence: d.confidence as number,
        status: d.status as string,
        madeAt: d.madeAt as string,
        relevanceScore: seedScoreMap.get(d.id as string) ?? 0.5,
        madeBy: decisionMakerMap.get(d.id as string),
      })),
      tasks: tasks.map((t) => ({
        id: t.id as string,
        title: t.title as string,
        status: t.status as string,
        priority: t.priority as string,
        relevanceScore: 0.4, // Tasks are secondary context
      })),
      topics: topics.map((t) => ({
        id: t.id as string,
        name: t.name as string,
        description: t.description as string | undefined,
        relevanceScore: seedScoreMap.get(t.id as string) ?? 0.3,
      })),
      relationships: [],
      totalScore: seedNodes.reduce((sum, n) => sum + n.score, 0),
    };
  }

  private scoreAndRank(context: RetrievedContext, query: ContextQuery): RetrievedContext {
    const { maxResults = 10 } = query;

    // Sort each category by relevance score
    context.meetings.sort((a, b) => b.relevanceScore - a.relevanceScore);
    context.decisions.sort((a, b) => b.relevanceScore - a.relevanceScore);
    context.tasks.sort((a, b) => b.relevanceScore - a.relevanceScore);
    context.topics.sort((a, b) => b.relevanceScore - a.relevanceScore);

    // Limit results
    context.meetings = context.meetings.slice(0, maxResults);
    context.decisions = context.decisions.slice(0, maxResults);
    context.tasks = context.tasks.slice(0, maxResults);
    context.topics = context.topics.slice(0, 5); // Topics are metadata

    return context;
  }

  private emptyContext(): RetrievedContext {
    return {
      meetings: [],
      decisions: [],
      tasks: [],
      topics: [],
      relationships: [],
      totalScore: 0,
    };
  }

  async getUserContext(
    userId: string,
    organizationId: string,
  ): Promise<{
    recentMeetings: MeetingContext[];
    pendingTasks: TaskContext[];
    recentDecisions: DecisionContext[];
    frequentTopics: TopicContext[];
  }> {
    if (!this.graphDb.isAvailable()) {
      return {
        recentMeetings: [],
        pendingTasks: [],
        recentDecisions: [],
        frequentTopics: [],
      };
    }

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (u:User {id: $userId})

        // Recent meetings (last 7 days)
        OPTIONAL MATCH (u)-[:ATTENDED]->(m:Meeting)
        WHERE m.organizationId = $orgId
        WITH u, m ORDER BY m.endTime DESC LIMIT 5
        WITH u, collect(properties(m)) AS recentMeetings

        // Pending tasks
        OPTIONAL MATCH (u)-[:ASSIGNED_TO]->(t:Task)
        WHERE t.organizationId = $orgId AND t.status IN ['TODO', 'IN_PROGRESS']
        WITH u, recentMeetings, collect(properties(t))[0..10] AS pendingTasks

        // Recent decisions user was involved in
        OPTIONAL MATCH (u)-[:MADE|AGREED_WITH]->(d:Decision)
        WHERE d.organizationId = $orgId
        WITH u, recentMeetings, pendingTasks, d ORDER BY d.madeAt DESC LIMIT 5
        WITH u, recentMeetings, pendingTasks, collect(properties(d)) AS recentDecisions

        // Frequently discussed topics
        OPTIONAL MATCH (u)-[:ATTENDED]->(m:Meeting)-[:DISCUSSED]->(topic:Topic)
        WHERE m.organizationId = $orgId
        WITH recentMeetings, pendingTasks, recentDecisions, topic, count(*) AS freq
        ORDER BY freq DESC LIMIT 5

        RETURN
          recentMeetings,
          pendingTasks,
          recentDecisions,
          collect({topic: properties(topic), frequency: freq}) AS frequentTopics
        `,
        {
          userId,
          orgId: organizationId,
        },
      );

      if (result.records.length === 0) {
        return {
          recentMeetings: [],
          pendingTasks: [],
          recentDecisions: [],
          frequentTopics: [],
        };
      }

      const record = result.records[0].toObject();
      const meetings = (record.recentMeetings as Record<string, unknown>[]) || [];
      const tasks = (record.pendingTasks as Record<string, unknown>[]) || [];
      const decisions = (record.recentDecisions as Record<string, unknown>[]) || [];
      const topics =
        (record.frequentTopics as { topic: Record<string, unknown>; frequency: number }[]) || [];

      return {
        recentMeetings: meetings.map((m) => ({
          id: m.id as string,
          title: m.title as string,
          summary: m.summary as string | undefined,
          startTime: m.startTime as string,
          endTime: m.endTime as string | undefined,
          relevanceScore: 1,
        })),
        pendingTasks: tasks.map((t) => ({
          id: t.id as string,
          title: t.title as string,
          status: t.status as string,
          priority: t.priority as string,
          relevanceScore: 1,
        })),
        recentDecisions: decisions.map((d) => ({
          id: d.id as string,
          title: d.title as string,
          description: d.description as string,
          decisionType: d.decisionType as string,
          confidence: d.confidence as number,
          status: d.status as string,
          madeAt: d.madeAt as string,
          relevanceScore: 1,
        })),
        frequentTopics: topics
          .filter((t) => t.topic)
          .map((t) => ({
            id: t.topic.id as string,
            name: t.topic.name as string,
            description: t.topic.description as string | undefined,
            relevanceScore: 1,
            mentionCount: t.frequency,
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
    meetingId: string,
  ): Promise<SuggestionContext> {
    if (!this.graphDb.isAvailable()) {
      return {
        recentDecisions: [],
        pastOutcomes: [],
        userPreferences: {},
      };
    }

    try {
      const result = await this.graphDb.runQuery(
        `
        // Recent decisions from organization (last 30 days)
        OPTIONAL MATCH (d:Decision {organizationId: $orgId})
        WHERE d.madeAt > datetime() - duration('P30D')
        WITH d ORDER BY d.madeAt DESC LIMIT 10
        WITH collect(properties(d)) AS recentDecisions

        // Past suggestion outcomes for user
        OPTIONAL MATCH (u:User {id: $userId})-[:REVIEWED]->(o:Outcome)
        WHERE o.organizationId = $orgId
        WITH recentDecisions, o ORDER BY o.createdAt DESC LIMIT 20
        WITH recentDecisions, collect(properties(o)) AS pastOutcomes

        // Calculate user preferences from outcomes.
        // Memgraph forbids aggregations inside CASE, so aggregate first in a
        // dedicated WITH, then derive the rates from the scalar counts.
        OPTIONAL MATCH (u:User {id: $userId})-[:REVIEWED]->(outcome:Outcome)
        WHERE outcome.organizationId = $orgId
        WITH recentDecisions, pastOutcomes,
          count(outcome) AS outcomeCount,
          count(CASE WHEN outcome.priorityModified THEN 1 END) AS priorityModCount,
          count(CASE WHEN outcome.titleModified THEN 1 END) AS titleModCount
        WITH recentDecisions, pastOutcomes,
          CASE WHEN outcomeCount > 0
            THEN toFloat(priorityModCount) / outcomeCount
            ELSE 0
          END AS priorityModRate,
          CASE WHEN outcomeCount > 0
            THEN toFloat(titleModCount) / outcomeCount
            ELSE 0
          END AS titleModRate

        RETURN
          recentDecisions,
          pastOutcomes,
          priorityModRate,
          titleModRate
        `,
        {
          userId,
          orgId: organizationId,
          meetingId,
        },
      );

      if (result.records.length === 0) {
        return {
          recentDecisions: [],
          pastOutcomes: [],
          userPreferences: {},
        };
      }

      const record = result.records[0].toObject();
      const decisions = (record.recentDecisions as Record<string, unknown>[]) || [];
      const outcomes = (record.pastOutcomes as Record<string, unknown>[]) || [];
      // The driver returns integer CASE results (e.g. the ELSE 0 branch) as
      // BigInt; coerce to a JS number before any arithmetic to avoid
      // "Cannot mix BigInt and other types".
      const priorityModRate = this.toNum(record.priorityModRate);
      const titleModRate = this.toNum(record.titleModRate);

      // Derive user preferences from modification patterns
      const userPreferences: UserSuggestionPreferences = {};

      if (priorityModRate > 0.3) {
        // User frequently changes priority - try to learn direction
        userPreferences.priorityBias = 'increase'; // Could be refined with more data
      }

      if (titleModRate > 0.5) {
        userPreferences.prefersVerbStartTitles = true;
      }

      userPreferences.averageModificationRate = (priorityModRate + titleModRate) / 2;

      return {
        recentDecisions: decisions.map((d) => ({
          id: d.id as string,
          title: d.title as string,
          description: d.description as string,
          decisionType: d.decisionType as string,
          confidence: d.confidence as number,
          status: (d.status as string) || 'active',
          madeAt: d.madeAt as string,
          relevanceScore: 1,
        })),
        pastOutcomes: outcomes.map((o) => {
          const modifications: string[] = [];
          if (o.titleModified) modifications.push('title');
          if (o.priorityModified) modifications.push('priority');
          if (o.dueDateModified) modifications.push('dueDate');
          if (o.assigneeModified) modifications.push('assignee');

          return {
            suggestionType: (o.suggestionType as string) || 'task',
            suggestionTitle: (o.suggestionTitle as string) || '',
            action:
              modifications.length > 0
                ? ('modified' as const)
                : (o.action as 'approved' | 'rejected' | 'modified') || 'approved',
            modifications: modifications.length > 0 ? modifications : undefined,
          };
        }),
        userPreferences,
      };
    } catch (error) {
      this.logger.error('Failed to get suggestion context', error);
      return {
        recentDecisions: [],
        pastOutcomes: [],
        userPreferences: {},
      };
    }
  }

  /**
   * Get assignment context for each team member in an organization.
   * Used by auto-assign AI to rank potential assignees.
   */
  async getAutoAssignContext(
    organizationId: string,
    _taskEmbedding: number[] | null,
  ): Promise<TeamMemberAssignmentContext[]> {
    if (!this.graphDb.isAvailable()) {
      this.logger.warn('Context graph not available - returning empty auto-assign context');
      return [];
    }

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (u:User)
        WHERE (u.active = true OR u.active IS NULL)
          AND (
            exists((u)-[:MEMBER_OF]->(:Organization {id: $orgId}))
            OR exists((u)-[:ATTENDED]->(:Meeting {organizationId: $orgId}))
            OR exists((u)-[:MADE]->(:Decision {organizationId: $orgId}))
            OR exists((u)-[:ASSIGNED_TO]->(:Task {organizationId: $orgId}))
            OR exists((u)-[:CREATED]->(:Task {organizationId: $orgId}))
            OR exists((u)-[:REVIEWED]->(:Outcome {organizationId: $orgId}))
          )

        // Active assigned tasks (workload)
        OPTIONAL MATCH (u)-[:ASSIGNED_TO]->(activeTask:Task)
        WHERE activeTask.organizationId = $orgId
          AND activeTask.status IN ['TODO', 'IN_PROGRESS', 'IN_REVIEW']
        WITH u, count(DISTINCT activeTask) AS assignedTaskCount

        // Completed tasks (experience signal)
        OPTIONAL MATCH (u)-[:ASSIGNED_TO]->(completedTask:Task)
        WHERE completedTask.organizationId = $orgId
          AND completedTask.status IN ['DONE', 'COMPLETED']
        WITH u, assignedTaskCount, count(DISTINCT completedTask) AS completedCount

        // Meeting participation (last 30 days)
        OPTIONAL MATCH (u)-[:ATTENDED]->(m:Meeting)
        WHERE m.organizationId = $orgId
          AND m.startTime > datetime() - duration('P30D')
        WITH u, assignedTaskCount, completedCount, count(DISTINCT m) AS meetingCount

        // Recent decisions
        OPTIONAL MATCH (u)-[:MADE]->(d:Decision)
        WHERE d.organizationId = $orgId
          AND d.madeAt > datetime() - duration('P30D')
        WITH u, assignedTaskCount, completedCount, meetingCount, count(DISTINCT d) AS decisionCount

        RETURN
          u.id AS userId,
          u.name AS name,
          u.email AS email,
          assignedTaskCount,
          completedCount AS completedSimilarTasks,
          meetingCount AS meetingParticipation,
          decisionCount AS recentDecisionCount
        ORDER BY assignedTaskCount ASC, completedCount DESC
        `,
        { orgId: organizationId },
      );

      return result.records.map((r: GraphRecord) => {
        const record = r.toObject();
        const email = typeof record.email === 'string' ? record.email.trim() : null;
        return {
          userId: record.userId as string,
          name: (record.name as string) ?? 'Unknown',
          email: email && email.length > 0 ? email : null,
          assignedTaskCount: this.toInt(record.assignedTaskCount),
          completedSimilarTasks: this.toInt(record.completedSimilarTasks),
          meetingParticipation: this.toInt(record.meetingParticipation),
          recentDecisionCount: this.toInt(record.recentDecisionCount),
          topicExpertiseScore: 0, // Computed separately if embedding available
        };
      });
    } catch (error) {
      this.logger.error('Failed to get auto-assign context', error);
      return [];
    }
  }

  /** Safely convert graph-driver integer to JS number */
  private toInt(value: unknown): number {
    if (typeof value === 'number') return value;
    if (value && typeof value === 'object' && 'toNumber' in value) {
      return (value as { toNumber: () => number }).toNumber();
    }
    return 0;
  }

  /**
   * Coerce a graph-driver numeric (number | bigint | Integer) to a JS number,
   * preserving fractional values. Use for floats/rates where toInt would
   * truncate; tolerates the driver returning integer branches as BigInt.
   */
  private toNum(value: unknown): number {
    if (typeof value === 'number') return value;
    if (typeof value === 'bigint') return Number(value);
    if (value && typeof value === 'object' && 'toNumber' in value) {
      return (value as { toNumber: () => number }).toNumber();
    }
    return 0;
  }

  async getExistingDecisions(
    organizationId: string,
    timeWindowDays: number,
    limit: number,
  ): Promise<ExistingDecision[]> {
    if (!this.graphDb.isAvailable()) {
      return [];
    }

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (d:Decision {organizationId: $orgId})
        WHERE d.madeAt > datetime() - duration('P' + $days + 'D')
        RETURN
          d.id AS id,
          d.title AS title,
          d.description AS description,
          d.decisionType AS decisionType,
          d.sourceType AS sourceType,
          d.sourceId AS sourceId,
          d.madeAt AS madeAt
        ORDER BY d.madeAt DESC
        LIMIT $limit
        `,
        {
          orgId: organizationId,
          days: timeWindowDays.toString(),
          limit: graphInt(limit),
        },
      );

      return result.records.map((r: GraphRecord) => {
        const record = r.toObject();
        return {
          id: record.id as string,
          title: record.title as string,
          description: record.description as string,
          decisionType: record.decisionType as string,
          sourceType: (record.sourceType as string) || 'unknown',
          sourceId: record.sourceId as string | undefined,
          madeAt: record.madeAt as string,
        };
      });
    } catch (error) {
      this.logger.error('Failed to get existing decisions', error);
      return [];
    }
  }
}
