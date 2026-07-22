import { Injectable, Logger } from '@nestjs/common';
import { GraphDbService } from '@/intelligence/context-graph/graph-db.service';
import type { TopicCluster } from '../insight-engine.types';
import { toNumber } from '../utils';

@Injectable()
export class TopicIntelligenceService {
  private readonly logger = new Logger(TopicIntelligenceService.name);

  constructor(private readonly graphDb: GraphDbService) {}

  async getTopicClusters(
    organizationId: string,
    options?: { userId?: string; daysBack?: number },
  ): Promise<TopicCluster[]> {
    if (!this.graphDb.isAvailable()) return [];

    const daysBack = options?.daysBack ?? 30;

    try {
      const params: Record<string, unknown> = {
        orgId: organizationId,
        days: daysBack.toString(),
      };

      const meetingMatch = options?.userId
        ? 'MATCH (user:User {id: $userId})-[:ATTENDED]->(m:Meeting {organizationId: $orgId})-[:DISCUSSED]->(t:Topic)'
        : 'MATCH (m:Meeting {organizationId: $orgId})-[:DISCUSSED]->(t:Topic)';
      if (options?.userId) params.userId = options.userId;

      const result = await this.graphDb.runQuery(
        `
        ${meetingMatch}
        WHERE m.startTime > datetime() - duration('P' + $days + 'D')

        WITH t, collect(DISTINCT {id: m.id, title: m.title, date: m.startTime}) AS meetings,
          count(DISTINCT m) AS meetingCount

        // Get decisions related to this topic's meetings
        OPTIONAL MATCH (d:Decision)-[:MADE_DURING]->(dm:Meeting)-[:DISCUSSED]->(t)
        WHERE dm.organizationId = $orgId

        WITH t, meetings, meetingCount,
          collect(DISTINCT {id: d.id, title: d.title, status: d.status}) AS decisions

        RETURN
          t.name AS name,
          t.description AS description,
          meetingCount,
          meetings,
          decisions,
          meetings[0].date AS firstMentioned,
          meetings[-1].date AS lastMentioned
        ORDER BY meetingCount DESC
        LIMIT 20
        `,
        params,
      );

      return result.records.map((r) => {
        const rec = r.toObject();
        const meetingCount = toNumber(rec.meetingCount);
        const decisions = ((rec.decisions as Record<string, unknown>[]) || []).filter((d) => d.id);
        const hasUnresolvedDecisions = decisions.some(
          (d) => d.status !== 'implemented' && d.status !== 'completed',
        );

        let status: TopicCluster['status'];
        if (meetingCount >= 3 && hasUnresolvedDecisions) {
          status = 'stalled';
        } else if (meetingCount >= 3) {
          status = 'recurring';
        } else if (meetingCount === 1) {
          status = 'trending';
        } else {
          status = 'resolved';
        }

        return {
          name: rec.name as string,
          description: (rec.description as string) || null,
          meetingCount,
          meetings: ((rec.meetings as Record<string, unknown>[]) || []).map((m) => ({
            id: m.id as string,
            title: m.title as string,
            date: m.date as string,
          })),
          decisions: decisions.map((d) => ({
            id: d.id as string,
            title: d.title as string,
            status: (d.status as string) || 'active',
          })),
          status,
          firstMentioned: (rec.firstMentioned as string) || '',
          lastMentioned: (rec.lastMentioned as string) || '',
        };
      });
    } catch (error) {
      this.logger.error('Failed to get topic clusters', error);
      return [];
    }
  }

  /** Get recurring topics (discussed in 3+ meetings) */
  async getRecurringTopics(organizationId: string, userId?: string): Promise<string[]> {
    const clusters = await this.getTopicClusters(organizationId, { userId });
    return clusters.filter((c) => c.meetingCount >= 3).map((c) => c.name);
  }

  /** Get stalled topics (recurring but with unresolved decisions) */
  async getStalledTopics(organizationId: string, userId?: string): Promise<TopicCluster[]> {
    const clusters = await this.getTopicClusters(organizationId, { userId });
    return clusters.filter((c) => c.status === 'stalled');
  }
}
