import { Injectable, Logger } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { DrizzleService } from '@/database/drizzle.service';
import {
  contextDecisions,
  contextSuggestionOutcomes,
  organizationContexts,
} from '@/database/schema/context-memory';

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

  constructor(private readonly drizzle: DrizzleService) {}

  /** The organization's learned context, or null before anything was learned. */
  async getContext(organizationId: string): Promise<OrganizationContextData | null> {
    try {
      const [row] = await this.drizzle.db
        .select()
        .from(organizationContexts)
        .where(eq(organizationContexts.organizationId, organizationId))
        .limit(1);
      if (!row) return null;
      return {
        terminology: row.terminology,
        decisionFramework: row.decisionFramework,
        communicationPreferences: row.communicationPreferences,
        commonTopics: row.commonTopics,
        teamPatterns: row.teamPatterns,
        priorityBias: row.priorityBias,
      };
    } catch (error) {
      this.logger.error(`Failed to get org context for ${organizationId}`, error);
      return null;
    }
  }

  private async save(
    organizationId: string,
    patch: Partial<typeof organizationContexts.$inferInsert>,
  ): Promise<void> {
    await this.drizzle.db
      .insert(organizationContexts)
      .values({ organizationId, ...patch })
      .onConflictDoUpdate({
        target: organizationContexts.organizationId,
        set: { ...patch, updatedAt: new Date() },
      });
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

  /** Recalculate common topics and terminology from the topics of the org's meetings */
  private async recalculateTopicsAndTerminology(organizationId: string): Promise<void> {
    try {
      const result = await this.drizzle.db.execute<{ name: string }>(sql`
        select min(topic->>'name') as name
        from meetings m
        join transcriptions t on t.meeting_id = m.id
        join meeting_summaries ms on ms.transcription_id = t.id
        cross join lateral jsonb_array_elements(
          case when jsonb_typeof(ms.topics) = 'array' then ms.topics else '[]'::jsonb end
        ) as topic
        where m.organization_id = ${organizationId}
          and coalesce(topic->>'name', '') <> ''
        group by lower(topic->>'name')
        order by count(distinct m.id) desc
        limit 20
      `);
      const topicNames = result.rows.map((row) => row.name);
      await this.save(organizationId, {
        terminology: topicNames,
        commonTopics: topicNames,
      });
      this.logger.log(`Recalculated topics/terminology for org ${organizationId}`);
    } catch (error) {
      this.logger.error(`Failed to recalculate topics for ${organizationId}`, error);
    }
  }

  /** Recalculate communication preferences from suggestion outcomes, including per-rule effectiveness */
  private async recalculateCommunicationPreferences(organizationId: string): Promise<void> {
    try {
      const outcomes = await this.drizzle.db
        .select({
          action: contextSuggestionOutcomes.action,
          ruleId: contextSuggestionOutcomes.ruleId,
          priorityModified: contextSuggestionOutcomes.priorityModified,
        })
        .from(contextSuggestionOutcomes)
        .where(eq(contextSuggestionOutcomes.organizationId, organizationId));

      const total = outcomes.length;
      if (total === 0) return;

      const approved = outcomes.filter(
        (o) => o.action === 'approved' || o.action === 'sent',
      ).length;
      const priorityChanges = outcomes.filter((o) => o.priorityModified).length;
      const approvalRate = approved / total;
      const modificationRate = priorityChanges / total;
      let priorityBias = 'neutral';
      if (modificationRate > 0.3) priorityBias = 'increase';
      else if (modificationRate < 0.1) priorityBias = 'decrease';

      const ruleEffectiveness: Record<
        string,
        { sent: number; skipped: number; rate: number; volume: number }
      > = {};
      for (const { ruleId, action } of outcomes) {
        if (!ruleId) continue;
        const rule = (ruleEffectiveness[ruleId] ??= {
          sent: 0,
          skipped: 0,
          rate: 0,
          volume: 0,
        });
        if (action === 'sent' || action === 'approved') rule.sent += 1;
        else if (action === 'skipped' || action === 'rejected') rule.skipped += 1;
      }
      for (const rule of Object.values(ruleEffectiveness)) {
        rule.volume = rule.sent + rule.skipped;
        rule.rate = rule.volume > 0 ? rule.sent / rule.volume : 0;
      }

      await this.save(organizationId, {
        communicationPreferences: {
          approvalRate,
          modificationRate,
          ruleEffectiveness,
        },
        priorityBias,
      });
      this.logger.log(`Recalculated communication preferences for org ${organizationId}`);
    } catch (error) {
      this.logger.error(`Failed to recalculate comm prefs for ${organizationId}`, error);
    }
  }

  /** Recalculate decision framework from decision patterns */
  private async recalculateDecisionFramework(organizationId: string): Promise<void> {
    try {
      const distribution = await this.drizzle.db
        .select({
          type: contextDecisions.decisionType,
          count: sql<number>`count(*)::int`,
          avgConfidence: sql<number>`avg(${contextDecisions.confidence})::float`,
        })
        .from(contextDecisions)
        .where(eq(contextDecisions.organizationId, organizationId))
        .groupBy(contextDecisions.decisionType)
        .orderBy(sql`count(*) desc`);
      if (distribution.length === 0) return;

      await this.save(organizationId, {
        decisionFramework: JSON.stringify(distribution),
      });
      this.logger.log(`Recalculated decision framework for org ${organizationId}`);
    } catch (error) {
      this.logger.error(`Failed to recalculate decision framework for ${organizationId}`, error);
    }
  }
}
