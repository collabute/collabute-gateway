import { Injectable, Logger } from '@nestjs/common';
import { Neo4jService } from '@/context-graph/neo4j.service';
import { DrizzleService } from '@/database/drizzle.service';
import { user } from '@/database/schema';
import { eq } from 'drizzle-orm';
import { DecisionTrackerService } from './decision-tracker.service';
import { TopicIntelligenceService } from './topic-intelligence.service';
import type { PersonalDigest } from '../insight-engine.types';

@Injectable()
export class DigestGeneratorService {
  private readonly logger = new Logger(DigestGeneratorService.name);

  constructor(
    private readonly neo4j: Neo4jService,
    private readonly drizzle: DrizzleService,
    private readonly decisionTracker: DecisionTrackerService,
    private readonly topicIntelligence: TopicIntelligenceService,
  ) {}

  async generatePersonalDigest(
    userId: string,
    organizationId: string,
    daysBack = 7,
  ): Promise<PersonalDigest | null> {
    if (!this.neo4j.isAvailable()) return null;

    try {
      const periodEnd = new Date().toISOString();
      const periodStart = new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000).toISOString();

      // Fetch weekly activity from Neo4j
      const result = await this.neo4j.runQuery(
        `
        MATCH (u:User {id: $userId})

        // Meetings attended this week
        OPTIONAL MATCH (u)-[:ATTENDED]->(m:Meeting {organizationId: $orgId})
        WHERE m.startTime > datetime($periodStart)
        WITH u, collect(DISTINCT {id: m.id, title: m.title}) AS meetings

        // Decisions made this week
        OPTIONAL MATCH (u)-[:MADE]->(d:Decision {organizationId: $orgId})
        WHERE d.madeAt > datetime($periodStart)

        // Check if decisions have follow-up tasks
        OPTIONAL MATCH (t:Task)-[:CREATED_FROM]->(d)

        WITH u, meetings,
          collect(DISTINCT {id: d.id, hasTask: t IS NOT NULL}) AS decisionData

        // Tasks created/completed this week
        OPTIONAL MATCH (u)-[:ASSIGNED_TO]->(task:Task {organizationId: $orgId})
        WHERE task.createdAt > datetime($periodStart) OR
              (task.status IN ['DONE', 'COMPLETED'] AND task.updatedAt > datetime($periodStart))

        WITH meetings, decisionData,
          collect(DISTINCT {
            id: task.id,
            status: task.status,
            isNew: task.createdAt > datetime($periodStart)
          }) AS taskData

        RETURN
          meetings,
          decisionData,
          taskData
        `,
        {
          userId,
          orgId: organizationId,
          periodStart,
        },
      );

      if (result.records.length === 0) return null;

      const rec = result.records[0].toObject();
      const meetings = ((rec.meetings as Record<string, unknown>[]) || []).filter((m) => m.id);
      const decisionData = ((rec.decisionData as Record<string, unknown>[]) || []).filter(
        (d) => d.id,
      );
      const taskData = ((rec.taskData as Record<string, unknown>[]) || []).filter((t) => t.id);

      const decisionsWithFollowUp = decisionData.filter((d) => d.hasTask).length;
      const orphanedDecisions = decisionData.length - decisionsWithFollowUp;

      const newTasks = taskData.filter((t) => t.isNew).length;
      const completedTasks = taskData.filter(
        (t) => t.status === 'DONE' || t.status === 'COMPLETED',
      ).length;
      const pendingTasks = taskData.filter(
        (t) => t.status !== 'DONE' && t.status !== 'COMPLETED' && t.status !== 'CANCELLED',
      ).length;

      // Get recurring topics
      const recurringTopics = await this.topicIntelligence.getRecurringTopics(
        organizationId,
        userId,
      );

      // Generate highlights and recommendations
      const highlights = this.generateHighlights(
        meetings.length,
        decisionData.length,
        completedTasks,
      );
      const recommendations = this.generateRecommendations(
        orphanedDecisions,
        pendingTasks,
        recurringTopics,
      );

      return {
        userId,
        periodStart,
        periodEnd,
        meetings: {
          total: meetings.length,
          titles: meetings.map((m) => m.title as string),
        },
        decisions: {
          total: decisionData.length,
          withFollowUp: decisionsWithFollowUp,
          orphaned: orphanedDecisions,
        },
        tasks: {
          created: newTasks,
          completed: completedTasks,
          pending: pendingTasks,
        },
        recurringTopics,
        highlights,
        recommendations,
      };
    } catch (error) {
      this.logger.error('Failed to generate personal digest', error);
      return null;
    }
  }

  private generateHighlights(
    meetingCount: number,
    decisionCount: number,
    completedTasks: number,
  ): string[] {
    const highlights: string[] = [];

    if (meetingCount > 0) {
      highlights.push(`Attended ${meetingCount} meeting${meetingCount > 1 ? 's' : ''}`);
    }
    if (decisionCount > 0) {
      highlights.push(`${decisionCount} decision${decisionCount > 1 ? 's' : ''} made`);
    }
    if (completedTasks > 0) {
      highlights.push(`${completedTasks} task${completedTasks > 1 ? 's' : ''} completed`);
    }

    return highlights;
  }

  private generateRecommendations(
    orphanedDecisions: number,
    pendingTasks: number,
    recurringTopics: string[],
  ): string[] {
    const recommendations: string[] = [];

    if (orphanedDecisions > 0) {
      recommendations.push(
        `${orphanedDecisions} decision${orphanedDecisions > 1 ? 's' : ''} have no follow-up tasks — consider creating action items`,
      );
    }
    if (pendingTasks > 5) {
      recommendations.push(`${pendingTasks} tasks pending — consider prioritizing or delegating`);
    }
    if (recurringTopics.length > 0) {
      recommendations.push(
        `Recurring topics: ${recurringTopics.slice(0, 3).join(', ')} — consider a dedicated session to resolve`,
      );
    }

    return recommendations;
  }
}
