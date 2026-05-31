import { Injectable, Logger } from '@nestjs/common';
import { GraphDbService } from '@/intelligence/context-graph/graph-db.service';
import { OrgContextService } from '@/intelligence/context-graph/services/org-context.service';
import { toNumber } from '../utils';
import type {
  OrgMemoryProfile,
  MemoryHealth,
  FeedbackStats,
  PreferenceDrift,
  MemoryDashboard,
} from '../insight-engine.types';

@Injectable()
export class MemoryAnalyticsService {
  private readonly logger = new Logger(MemoryAnalyticsService.name);

  constructor(
    private readonly graphDb: GraphDbService,
    private readonly orgContext: OrgContextService,
  ) {}

  async getMemoryDashboard(organizationId: string, days = 30): Promise<MemoryDashboard> {
    const [profile, health, feedback, drift] = await Promise.all([
      this.getOrgMemoryProfile(organizationId),
      this.getMemoryHealth(organizationId),
      this.getFeedbackStats(organizationId, days),
      this.getPreferenceDrift(organizationId, days),
    ]);

    return { profile, health, feedback, drift };
  }

  async getOrgMemoryProfile(organizationId: string): Promise<OrgMemoryProfile> {
    const ctx = await this.orgContext.getContext(organizationId);

    if (!ctx) {
      return {
        terminology: [],
        commonTopics: [],
        decisionFramework: '',
        communicationPreferences: {},
        priorityBias: 'neutral',
        lastUpdated: '',
      };
    }

    // Fetch lastUpdated from the node directly
    let lastUpdated = '';
    if (this.graphDb.isAvailable()) {
      try {
        const result = await this.graphDb.runQuery(
          `MATCH (oc:OrganizationContext {organizationId: $orgId}) RETURN oc.updatedAt AS updatedAt`,
          { orgId: organizationId },
        );
        if (result.records.length > 0) {
          lastUpdated = String(result.records[0].get('updatedAt') ?? '');
        }
      } catch {
        // Non-critical
      }
    }

    return {
      terminology: ctx.terminology,
      commonTopics: ctx.commonTopics,
      decisionFramework: ctx.decisionFramework,
      communicationPreferences: ctx.communicationPreferences,
      priorityBias: ctx.priorityBias,
      lastUpdated,
    };
  }

  async getMemoryHealth(organizationId: string): Promise<MemoryHealth> {
    if (!this.graphDb.isAvailable()) {
      return {
        totalNodes: 0,
        nodesByType: [],
        tierDistribution: [],
        expiringIn7Days: 0,
        embeddingCoverage: { withEmbedding: 0, withoutEmbedding: 0 },
      };
    }

    try {
      // Node counts by type and tier
      const nodeResult = await this.graphDb.runQuery(
        `
        MATCH (n {organizationId: $orgId})
        WHERE n:Meeting OR n:Decision OR n:Task OR n:Topic OR n:Outcome OR n:TranscriptSegment OR n:AITrace OR n:ToolCall OR n:Action
        WITH [l IN labels(n) WHERE l IN ['Meeting', 'Decision', 'Task', 'Topic', 'Outcome', 'TranscriptSegment', 'AITrace', 'ToolCall', 'Action']][0] AS nodeType, n.memoryTier AS tier,
             n.memoryWeight AS weight, n.embedding IS NOT NULL AS hasEmbed
        RETURN nodeType, tier, count(*) AS count,
               avg(CASE WHEN weight IS NOT NULL THEN weight ELSE 0 END) AS avgWeight,
               sum(CASE WHEN hasEmbed THEN 1 ELSE 0 END) AS withEmbed,
               sum(CASE WHEN hasEmbed THEN 0 ELSE 1 END) AS withoutEmbed
        `,
        { orgId: organizationId },
      );

      const typeMap = new Map<string, { count: number; totalWeight: number }>();
      const tierMap = new Map<string, number>();
      let totalNodes = 0;
      let withEmbedding = 0;
      let withoutEmbedding = 0;

      for (const r of nodeResult.records) {
        const nodeType = r.get('nodeType') as string;
        const tier = (r.get('tier') as string) ?? 'unknown';
        const count = toNumber(r.get('count'));
        const avgWeight =
          typeof r.get('avgWeight') === 'number' ? (r.get('avgWeight') as number) : 0;

        totalNodes += count;
        withEmbedding += toNumber(r.get('withEmbed'));
        withoutEmbedding += toNumber(r.get('withoutEmbed'));

        const existing = typeMap.get(nodeType) ?? { count: 0, totalWeight: 0 };
        typeMap.set(nodeType, {
          count: existing.count + count,
          totalWeight: existing.totalWeight + avgWeight * count,
        });

        tierMap.set(tier, (tierMap.get(tier) ?? 0) + count);
      }

      const nodesByType = Array.from(typeMap.entries()).map(([type, data]) => ({
        type,
        count: data.count,
        avgWeight: data.count > 0 ? data.totalWeight / data.count : 0,
      }));

      const tierDistribution = Array.from(tierMap.entries()).map(([tier, count]) => ({
        tier,
        count,
      }));

      // Expiring in 7 days
      let expiringIn7Days = 0;
      try {
        const expiryResult = await this.graphDb.runQuery(
          `
          MATCH (n {organizationId: $orgId})
          WHERE n.expiresAt IS NOT NULL
            AND n.expiresAt > datetime()
            AND n.expiresAt < datetime() + duration('P7D')
          RETURN count(n) AS expiring
          `,
          { orgId: organizationId },
        );
        if (expiryResult.records.length > 0) {
          expiringIn7Days = toNumber(expiryResult.records[0].get('expiring'));
        }
      } catch {
        // Non-critical
      }

      return {
        totalNodes,
        nodesByType,
        tierDistribution,
        expiringIn7Days,
        embeddingCoverage: { withEmbedding, withoutEmbedding },
      };
    } catch (error) {
      this.logger.error(`Failed to get memory health for ${organizationId}`, error);
      return {
        totalNodes: 0,
        nodesByType: [],
        tierDistribution: [],
        expiringIn7Days: 0,
        embeddingCoverage: { withEmbedding: 0, withoutEmbedding: 0 },
      };
    }
  }

  async getFeedbackStats(organizationId: string, days = 30): Promise<FeedbackStats> {
    if (!this.graphDb.isAvailable()) {
      return { totalOutcomes: 0, overallAcceptanceRate: 0, byRule: [] };
    }

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (o:Outcome {organizationId: $orgId})
        WHERE o.ruleId IS NOT NULL AND o.createdAt > datetime() - duration('P' + $days + 'D')
        RETURN o.ruleId AS ruleId, o.action AS action, count(*) AS cnt
        `,
        { orgId: organizationId, days: days.toString() },
      );

      const ruleMap = new Map<string, { sent: number; skipped: number }>();
      let totalSent = 0;
      let totalSkipped = 0;

      for (const r of result.records) {
        const ruleId = r.get('ruleId') as string;
        const action = r.get('action') as string;
        const cnt = toNumber(r.get('cnt'));

        const existing = ruleMap.get(ruleId) ?? { sent: 0, skipped: 0 };

        if (action === 'sent' || action === 'approved') {
          existing.sent += cnt;
          totalSent += cnt;
        } else if (action === 'skipped' || action === 'rejected') {
          existing.skipped += cnt;
          totalSkipped += cnt;
        }

        ruleMap.set(ruleId, existing);
      }

      const totalOutcomes = totalSent + totalSkipped;
      const overallAcceptanceRate = totalOutcomes > 0 ? totalSent / totalOutcomes : 0;

      const byRule = Array.from(ruleMap.entries()).map(([ruleId, data]) => {
        const volume = data.sent + data.skipped;
        return {
          ruleId,
          sent: data.sent,
          skipped: data.skipped,
          rate: volume > 0 ? data.sent / volume : 0,
        };
      });

      return { totalOutcomes, overallAcceptanceRate, byRule };
    } catch (error) {
      this.logger.error(`Failed to get feedback stats for ${organizationId}`, error);
      return { totalOutcomes: 0, overallAcceptanceRate: 0, byRule: [] };
    }
  }

  async getPreferenceDrift(organizationId: string, days = 30): Promise<PreferenceDrift[]> {
    if (!this.graphDb.isAvailable()) return [];

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (o:Outcome {organizationId: $orgId})
        WHERE o.ruleId IS NOT NULL
        WITH o.ruleId AS ruleId, o.action AS action, o.createdAt AS ts,
             datetime() - duration('P' + $days + 'D') AS cutoff
        WITH ruleId, action,
             CASE WHEN ts >= cutoff THEN 'recent' ELSE 'older' END AS window,
             count(*) AS cnt
        RETURN ruleId, window, action, cnt
        `,
        { orgId: organizationId, days: days.toString() },
      );

      const windowMap = new Map<
        string,
        { recent: { sent: number; total: number }; older: { sent: number; total: number } }
      >();

      for (const r of result.records) {
        const ruleId = r.get('ruleId') as string;
        const window = r.get('window') as 'recent' | 'older';
        const action = r.get('action') as string;
        const cnt = toNumber(r.get('cnt'));

        if (!windowMap.has(ruleId)) {
          windowMap.set(ruleId, {
            recent: { sent: 0, total: 0 },
            older: { sent: 0, total: 0 },
          });
        }

        const entry = windowMap.get(ruleId)!;
        entry[window].total += cnt;
        if (action === 'sent' || action === 'approved') {
          entry[window].sent += cnt;
        }
      }

      const drifts: PreferenceDrift[] = [];
      for (const [ruleId, data] of windowMap.entries()) {
        const currentRate = data.recent.total > 0 ? data.recent.sent / data.recent.total : 0;
        const previousRate = data.older.total > 0 ? data.older.sent / data.older.total : 0;
        const volume = data.recent.total + data.older.total;
        const delta = currentRate - previousRate;

        let direction: PreferenceDrift['direction'] = 'stable';
        if (Math.abs(delta) > 0.1) {
          direction = delta > 0 ? 'improving' : 'declining';
        }

        drifts.push({ ruleId, currentRate, previousRate, direction, volume });
      }

      return drifts;
    } catch (error) {
      this.logger.error(`Failed to get preference drift for ${organizationId}`, error);
      return [];
    }
  }
}
