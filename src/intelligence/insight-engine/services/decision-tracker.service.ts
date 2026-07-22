import { Injectable, Logger } from '@nestjs/common';
import { GraphDbService, graphInt } from '@/intelligence/context-graph/graph-db.service';
import type {
  DecisionLifecycle,
  DecisionLifecycleStatus,
  DecisionTimeline,
  DecisionTimelineEvent,
} from '../insight-engine.types';

@Injectable()
export class DecisionTrackerService {
  private readonly logger = new Logger(DecisionTrackerService.name);

  constructor(private readonly graphDb: GraphDbService) {}

  async listDecisions(
    organizationId: string,
    options?: { status?: DecisionLifecycleStatus; limit?: number },
  ): Promise<DecisionLifecycle[]> {
    if (!this.graphDb.isAvailable()) return [];

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (d:Decision {organizationId: $orgId})

        // Get meeting where decision was made
        OPTIONAL MATCH (d)-[:MADE_DURING]->(m:Meeting)

        // Get who made the decision
        OPTIONAL MATCH (u:User)-[:MADE]->(d)

        // Get linked tasks
        OPTIONAL MATCH (t:Task)-[:CREATED_FROM]->(d)

        WITH d, m, u,
          collect(DISTINCT t.id) AS taskIds,
          collect(DISTINCT t.status) AS taskStatuses

        RETURN
          d.id AS id,
          d.title AS title,
          d.description AS description,
          d.decisionType AS decisionType,
          d.status AS rawStatus,
          d.madeAt AS madeAt,
          u.name AS madeBy,
          m.id AS meetingId,
          m.title AS meetingTitle,
          taskIds,
          taskStatuses
        ORDER BY d.madeAt DESC
        LIMIT $limit
        `,
        { orgId: organizationId, limit: graphInt(options?.limit ?? 50) },
      );

      const decisions = result.records.map((r) => {
        const rec = r.toObject();
        const taskIds = ((rec.taskIds as string[]) || []).filter(Boolean);
        const taskStatuses = ((rec.taskStatuses as string[]) || []).filter(Boolean);

        const status = this.deriveLifecycleStatus(taskIds, taskStatuses);

        return {
          id: rec.id as string,
          title: rec.title as string,
          description: rec.description as string,
          decisionType: rec.decisionType as string,
          status,
          madeAt: rec.madeAt as string,
          madeBy: (rec.madeBy as string) || null,
          meetingId: (rec.meetingId as string) || null,
          meetingTitle: (rec.meetingTitle as string) || null,
          linkedTaskIds: taskIds,
          hasFollowUp: taskIds.length > 0,
        };
      });

      if (options?.status) {
        return decisions.filter((d) => d.status === options.status);
      }

      return decisions;
    } catch (error) {
      this.logger.error('Failed to list decisions', error);
      return [];
    }
  }

  async getTimeline(decisionId: string, organizationId: string): Promise<DecisionTimeline | null> {
    if (!this.graphDb.isAvailable()) return null;

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (d:Decision {id: $decisionId, organizationId: $orgId})

        OPTIONAL MATCH (d)-[:MADE_DURING]->(m:Meeting)
        OPTIONAL MATCH (u:User)-[:MADE]->(d)
        OPTIONAL MATCH (t:Task)-[:CREATED_FROM]->(d)

        // Find meetings that mentioned this decision's topic
        OPTIONAL MATCH (d)<-[:REFERENCES]-(mention:Meeting)

        RETURN
          properties(d) AS decision,
          u.name AS madeBy,
          m.id AS meetingId,
          m.title AS meetingTitle,
          collect(DISTINCT {taskId: t.id, taskTitle: t.title, taskStatus: t.status, taskCreatedAt: t.createdAt}) AS tasks,
          collect(DISTINCT {mentionId: mention.id, mentionTitle: mention.title, mentionDate: mention.startTime}) AS mentions
        `,
        { decisionId, orgId: organizationId },
      );

      if (result.records.length === 0) return null;

      const rec = result.records[0].toObject();
      const decision = rec.decision as Record<string, unknown>;
      const tasks = (rec.tasks as Record<string, unknown>[]) || [];
      const mentions = (rec.mentions as Record<string, unknown>[]) || [];

      const taskIds = tasks.filter((t) => t.taskId).map((t) => t.taskId as string);
      const taskStatuses = tasks.filter((t) => t.taskStatus).map((t) => t.taskStatus as string);
      const status = this.deriveLifecycleStatus(taskIds, taskStatuses);

      const events: DecisionTimelineEvent[] = [];

      // Decision made event
      events.push({
        type: 'decided',
        timestamp: decision.madeAt as string,
        description: `Decision made${rec.madeBy ? ` by ${rec.madeBy}` : ''}${rec.meetingTitle ? ` during "${rec.meetingTitle}"` : ''}`,
        referenceId: (rec.meetingId as string) || undefined,
      });

      // Task events
      for (const t of tasks) {
        if (!t.taskId) continue;
        events.push({
          type: 'task-created',
          timestamp: (t.taskCreatedAt as string) || (decision.madeAt as string),
          description: `Task created: ${t.taskTitle}`,
          referenceId: t.taskId as string,
        });
      }

      // Mention events
      for (const m of mentions) {
        if (!m.mentionId) continue;
        events.push({
          type: 'mentioned',
          timestamp: (m.mentionDate as string) || '',
          description: `Referenced in meeting: ${m.mentionTitle}`,
          referenceId: m.mentionId as string,
        });
      }

      // Sort events chronologically
      events.sort((a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime());

      return {
        decision: {
          id: decision.id as string,
          title: decision.title as string,
          description: decision.description as string,
          decisionType: decision.decisionType as string,
          status,
          madeAt: decision.madeAt as string,
          madeBy: (rec.madeBy as string) || null,
          meetingId: (rec.meetingId as string) || null,
          meetingTitle: (rec.meetingTitle as string) || null,
          linkedTaskIds: taskIds,
          hasFollowUp: taskIds.length > 0,
        },
        events,
      };
    } catch (error) {
      this.logger.error('Failed to get decision timeline', error);
      return null;
    }
  }

  private deriveLifecycleStatus(
    taskIds: string[],
    taskStatuses: string[],
  ): DecisionLifecycleStatus {
    if (taskIds.length === 0) return 'orphaned';

    const hasCompleted = taskStatuses.some((s) => s === 'DONE' || s === 'COMPLETED');
    const hasInProgress = taskStatuses.some((s) => s === 'IN_PROGRESS' || s === 'IN_REVIEW');

    if (hasCompleted && !hasInProgress) return 'completed';
    if (hasInProgress) return 'in-progress';
    return 'task-created';
  }
}
