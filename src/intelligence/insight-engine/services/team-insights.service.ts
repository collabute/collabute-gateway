import { Injectable, Logger } from '@nestjs/common';
import { GraphDbService } from '@/intelligence/context-graph/graph-db.service';
import { DecisionTrackerService } from './decision-tracker.service';
import { TopicIntelligenceService } from './topic-intelligence.service';
import type { TeamInsights } from '../insight-engine.types';
import { toNumber } from '../utils';

@Injectable()
export class TeamInsightsService {
  private readonly logger = new Logger(TeamInsightsService.name);

  constructor(
    private readonly graphDb: GraphDbService,
    private readonly decisionTracker: DecisionTrackerService,
    private readonly topicIntelligence: TopicIntelligenceService,
  ) {}

  async getTeamInsights(organizationId: string, daysBack = 7): Promise<TeamInsights | null> {
    if (!this.graphDb.isAvailable()) return null;

    try {
      const periodStart = new Date(Date.now() - daysBack * 24 * 60 * 60 * 1000).toISOString();
      const periodEnd = new Date().toISOString();

      // Fetch team-wide activity
      const result = await this.graphDb.runQuery(
        `
        // Total meetings and decisions in period
        OPTIONAL MATCH (m:Meeting {organizationId: $orgId})
        WHERE m.startTime > datetime($periodStart)
        WITH collect(DISTINCT m.id) AS meetingIds, count(DISTINCT m) AS totalMeetings

        OPTIONAL MATCH (d:Decision {organizationId: $orgId})
        WHERE d.madeAt > datetime($periodStart)

        // Check follow-up for decisions
        OPTIONAL MATCH (t:Task)-[:CREATED_FROM]->(d)
        WITH meetingIds, totalMeetings,
          count(DISTINCT d) AS totalDecisions,
          count(DISTINCT CASE WHEN t IS NOT NULL THEN d END) AS decisionsWithTasks

        // Member activity
        OPTIONAL MATCH (u:User)-[:MEMBER_OF]->(:Organization {id: $orgId})
        OPTIONAL MATCH (u)-[:ATTENDED]->(m2:Meeting {organizationId: $orgId})
        WHERE m2.startTime > datetime($periodStart)
        OPTIONAL MATCH (u)-[:MADE]->(d2:Decision {organizationId: $orgId})
        WHERE d2.madeAt > datetime($periodStart)
        OPTIONAL MATCH (u)-[:ASSIGNED_TO]->(t2:Task {organizationId: $orgId})
        WHERE t2.status IN ['DONE', 'COMPLETED'] AND t2.updatedAt > datetime($periodStart)

        WITH totalMeetings, totalDecisions, decisionsWithTasks,
          u, count(DISTINCT m2) AS meetingsAttended,
          count(DISTINCT d2) AS decisionsMade,
          count(DISTINCT t2) AS tasksCompleted

        RETURN
          totalMeetings,
          totalDecisions,
          decisionsWithTasks,
          collect({
            userId: u.id,
            name: u.name,
            meetingsAttended: meetingsAttended,
            decisionsMade: decisionsMade,
            tasksCompleted: tasksCompleted
          }) AS memberActivity
        `,
        { orgId: organizationId, periodStart },
      );

      if (result.records.length === 0) return null;

      const rec = result.records[0].toObject();
      const totalMeetings = toNumber(rec.totalMeetings);
      const totalDecisions = toNumber(rec.totalDecisions);
      const decisionsWithTasks = toNumber(rec.decisionsWithTasks);

      // Get topic trends and orphaned decisions
      const [topicTrends, allDecisions] = await Promise.all([
        this.topicIntelligence.getTopicClusters(organizationId, { daysBack }),
        this.decisionTracker.listDecisions(organizationId, { status: 'orphaned', limit: 10 }),
      ]);

      const memberActivity = ((rec.memberActivity as Record<string, unknown>[]) || [])
        .filter((m) => m.userId)
        .map((m) => ({
          userId: m.userId as string,
          name: (m.name as string) || null,
          meetingsAttended: toNumber(m.meetingsAttended),
          decisionsMade: toNumber(m.decisionsMade),
          tasksCompleted: toNumber(m.tasksCompleted),
        }));

      const followThroughRate = totalDecisions > 0 ? decisionsWithTasks / totalDecisions : 0;

      return {
        organizationId,
        periodStart,
        periodEnd,
        meetingEfficiency: {
          totalMeetings,
          totalDecisions,
          decisionsPerMeeting: totalMeetings > 0 ? totalDecisions / totalMeetings : 0,
        },
        followThroughRate,
        topicTrends,
        orphanedDecisions: allDecisions,
        memberActivity,
      };
    } catch (error) {
      this.logger.error('Failed to get team insights', error);
      return null;
    }
  }
}
