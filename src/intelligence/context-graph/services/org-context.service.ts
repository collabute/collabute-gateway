import { Injectable, Logger } from '@nestjs/common';
import { GraphDbService } from '../graph-db.service';
import type { OrganizationContextNode } from '../interfaces';

/** Thresholds for auto-learning triggers */
const MEETINGS_BEFORE_RECALC = 5;
const REVIEWS_BEFORE_RECALC = 10;
const DECISIONS_BEFORE_RECALC = 3;

export interface OrganizationContextData {
  terminology: string[];
  decisionFramework: string;
  communicationPreferences: Record<string, unknown>;
  commonTopics: string[];
  teamPatterns: Record<string, unknown>;
  priorityBias: string;
}

@Injectable()
export class OrgContextService {
  private readonly logger = new Logger(OrgContextService.name);

  /** Counters for auto-learning triggers (per org) */
  private meetingCounters = new Map<string, number>();
  private reviewCounters = new Map<string, number>();
  private decisionCounters = new Map<string, number>();

  constructor(private readonly graphDb: GraphDbService) {}

  /** Get or create organization context */
  async getContext(organizationId: string): Promise<OrganizationContextData | null> {
    if (!this.graphDb.isAvailable()) return null;

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (oc:OrganizationContext {organizationId: $orgId})
        RETURN oc
        `,
        { orgId: organizationId },
      );

      if (result.records.length === 0) return null;

      const node = result.records[0].get('oc').properties as OrganizationContextNode;
      return {
        terminology: node.terminology ?? [],
        decisionFramework: node.decisionFramework ?? '',
        communicationPreferences: this.parseJson(node.communicationPreferences),
        commonTopics: node.commonTopics ?? [],
        teamPatterns: this.parseJson(node.teamPatterns),
        priorityBias: node.priorityBias ?? 'neutral',
      };
    } catch (error) {
      this.logger.error(`Failed to get org context for ${organizationId}`, error);
      return null;
    }
  }

  /** Signal a meeting was completed, potentially triggering recalculation */
  async onMeetingCompleted(organizationId: string): Promise<void> {
    const count = (this.meetingCounters.get(organizationId) ?? 0) + 1;
    this.meetingCounters.set(organizationId, count);

    if (count >= MEETINGS_BEFORE_RECALC) {
      this.meetingCounters.set(organizationId, 0);
      await this.recalculateTopicsAndTerminology(organizationId);
    }
  }

  /** Signal a suggestion was reviewed */
  async onSuggestionReviewed(organizationId: string): Promise<void> {
    const count = (this.reviewCounters.get(organizationId) ?? 0) + 1;
    this.reviewCounters.set(organizationId, count);

    if (count >= REVIEWS_BEFORE_RECALC) {
      this.reviewCounters.set(organizationId, 0);
      await this.recalculateCommunicationPreferences(organizationId);
    }
  }

  /** Signal a decision was extracted */
  async onDecisionExtracted(organizationId: string): Promise<void> {
    const count = (this.decisionCounters.get(organizationId) ?? 0) + 1;
    this.decisionCounters.set(organizationId, count);

    if (count >= DECISIONS_BEFORE_RECALC) {
      this.decisionCounters.set(organizationId, 0);
      await this.recalculateDecisionFramework(organizationId);
    }
  }

  /** Recalculate common topics and terminology from graph data */
  private async recalculateTopicsAndTerminology(organizationId: string): Promise<void> {
    if (!this.graphDb.isAvailable()) return;

    try {
      await this.graphDb.runWriteQuery(
        `
        // Gather top topics by mention frequency
        OPTIONAL MATCH (t:Topic {organizationId: $orgId})<-[:DISCUSSED]-(m:Meeting)
        WITH t, count(m) AS mentions
        WHERE t IS NOT NULL
        ORDER BY mentions DESC
        LIMIT 20
        WITH collect(t.name) AS topicNames

        // Merge into OrganizationContext
        MERGE (oc:OrganizationContext {organizationId: $orgId})
        ON CREATE SET
          oc.id = $orgId + '_context',
          oc.terminology = topicNames,
          oc.commonTopics = topicNames,
          oc.decisionFramework = '',
          oc.communicationPreferences = '{}',
          oc.teamPatterns = '{}',
          oc.priorityBias = 'neutral',
          oc.updatedAt = datetime()
        ON MATCH SET
          oc.terminology = topicNames,
          oc.commonTopics = topicNames,
          oc.updatedAt = datetime()

        // Link to Organization
        WITH oc
        MERGE (o:Organization {id: $orgId})
        MERGE (oc)-[:HAS_CONTEXT]->(o)
        `,
        { orgId: organizationId },
      );

      this.logger.log(`Recalculated topics/terminology for org ${organizationId}`);
    } catch (error) {
      this.logger.error(`Failed to recalculate topics for ${organizationId}`, error);
    }
  }

  /** Recalculate communication preferences from suggestion outcomes, including per-rule effectiveness */
  private async recalculateCommunicationPreferences(organizationId: string): Promise<void> {
    if (!this.graphDb.isAvailable()) return;

    try {
      // Overall stats
      const overallResult = await this.graphDb.runQuery(
        `
        MATCH (o:Outcome {organizationId: $orgId})
        WITH
          count(*) AS total,
          sum(CASE WHEN o.action IN ['approved', 'sent'] THEN 1 ELSE 0 END) AS approved,
          sum(CASE WHEN o.priorityModified = true THEN 1 ELSE 0 END) AS priorityChanges,
          sum(CASE WHEN o.titleModified = true THEN 1 ELSE 0 END) AS titleChanges
        RETURN total, approved, priorityChanges, titleChanges
        `,
        { orgId: organizationId },
      );

      if (overallResult.records.length === 0) return;

      const record = overallResult.records[0];
      const total = record.get('total')?.toNumber?.() ?? 0;
      const approved = record.get('approved')?.toNumber?.() ?? 0;
      const priorityChanges = record.get('priorityChanges')?.toNumber?.() ?? 0;

      if (total === 0) return;

      const approvalRate = approved / total;
      const modificationRate = priorityChanges / total;
      let priorityBias = 'neutral';
      if (modificationRate > 0.3) priorityBias = 'increase';
      else if (modificationRate < 0.1) priorityBias = 'decrease';

      // Per-rule effectiveness
      const ruleResult = await this.graphDb.runQuery(
        `
        MATCH (o:Outcome {organizationId: $orgId})
        WHERE o.ruleId IS NOT NULL
        WITH o.ruleId AS ruleId, o.action AS action, count(*) AS cnt
        RETURN ruleId, action, cnt
        `,
        { orgId: organizationId },
      );

      const ruleEffectiveness: Record<
        string,
        { sent: number; skipped: number; rate: number; volume: number }
      > = {};
      for (const r of ruleResult.records) {
        const ruleId = r.get('ruleId') as string;
        const action = r.get('action') as string;
        const cnt = (r.get('cnt') as { toNumber?: () => number })?.toNumber?.() ?? 0;

        if (!ruleEffectiveness[ruleId]) {
          ruleEffectiveness[ruleId] = { sent: 0, skipped: 0, rate: 0, volume: 0 };
        }

        if (action === 'sent' || action === 'approved') {
          ruleEffectiveness[ruleId].sent += cnt;
        } else if (action === 'skipped' || action === 'rejected') {
          ruleEffectiveness[ruleId].skipped += cnt;
        }
      }

      for (const ruleId of Object.keys(ruleEffectiveness)) {
        const rule = ruleEffectiveness[ruleId];
        rule.volume = rule.sent + rule.skipped;
        rule.rate = rule.volume > 0 ? rule.sent / rule.volume : 0;
      }

      const preferences = JSON.stringify({
        approvalRate,
        modificationRate,
        ruleEffectiveness,
      });

      await this.graphDb.runWriteQuery(
        `
        MERGE (oc:OrganizationContext {organizationId: $orgId})
        ON CREATE SET
          oc.id = $orgId + '_context',
          oc.terminology = [],
          oc.commonTopics = [],
          oc.decisionFramework = '',
          oc.communicationPreferences = $prefs,
          oc.teamPatterns = '{}',
          oc.priorityBias = $bias,
          oc.updatedAt = datetime()
        ON MATCH SET
          oc.communicationPreferences = $prefs,
          oc.priorityBias = $bias,
          oc.updatedAt = datetime()

        WITH oc
        MERGE (o:Organization {id: $orgId})
        MERGE (oc)-[:HAS_CONTEXT]->(o)
        `,
        { orgId: organizationId, prefs: preferences, bias: priorityBias },
      );

      this.logger.log(`Recalculated communication preferences for org ${organizationId}`);
    } catch (error) {
      this.logger.error(`Failed to recalculate comm prefs for ${organizationId}`, error);
    }
  }

  /** Recalculate decision framework from decision patterns */
  private async recalculateDecisionFramework(organizationId: string): Promise<void> {
    if (!this.graphDb.isAvailable()) return;

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (d:Decision {organizationId: $orgId})
        WITH d.decisionType AS dtype, count(*) AS cnt,
             avg(d.confidence) AS avgConf
        ORDER BY cnt DESC
        RETURN collect({type: dtype, count: cnt, avgConfidence: avgConf}) AS distribution
        `,
        { orgId: organizationId },
      );

      if (result.records.length === 0) return;

      const distribution = result.records[0].get('distribution');
      const framework = JSON.stringify(distribution);

      await this.graphDb.runWriteQuery(
        `
        MERGE (oc:OrganizationContext {organizationId: $orgId})
        ON CREATE SET
          oc.id = $orgId + '_context',
          oc.terminology = [],
          oc.commonTopics = [],
          oc.decisionFramework = $framework,
          oc.communicationPreferences = '{}',
          oc.teamPatterns = '{}',
          oc.priorityBias = 'neutral',
          oc.updatedAt = datetime()
        ON MATCH SET
          oc.decisionFramework = $framework,
          oc.updatedAt = datetime()

        WITH oc
        MERGE (o:Organization {id: $orgId})
        MERGE (oc)-[:HAS_CONTEXT]->(o)
        `,
        { orgId: organizationId, framework },
      );

      this.logger.log(`Recalculated decision framework for org ${organizationId}`);
    } catch (error) {
      this.logger.error(`Failed to recalculate decision framework for ${organizationId}`, error);
    }
  }

  private parseJson(value: string | undefined): Record<string, unknown> {
    if (!value) return {};
    try {
      return JSON.parse(value) as Record<string, unknown>;
    } catch {
      return {};
    }
  }
}
