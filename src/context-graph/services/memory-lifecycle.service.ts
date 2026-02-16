import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { Neo4jService } from '../neo4j.service';
import type { MemoryTier } from '../interfaces';

/** Duration constants */
const LONG_TERM_DAYS = 120;
const SHORT_TERM_DAYS = 10;
const PROMOTION_WEIGHT = 0.7;

interface MemoryAssignment {
  weight: number;
  tier: MemoryTier;
  expiresAt: string; // Neo4j duration expression e.g. 'P120D'
}

@Injectable()
export class MemoryLifecycleService {
  private readonly logger = new Logger(MemoryLifecycleService.name);

  constructor(private readonly neo4j: Neo4jService) {}

  /** Compute memory tier and expiry from a given weight */
  static computeTier(weight: number): MemoryAssignment {
    const tier: MemoryTier = weight >= 0.6 ? 'long' : 'short';
    const days = tier === 'long' ? LONG_TERM_DAYS : SHORT_TERM_DAYS;
    return { weight, tier, expiresAt: `P${days}D` };
  }

  /**
   * Daily cleanup: remove expired nodes.
   * Runs at 3 AM every day.
   */
  @Cron(CronExpression.EVERY_DAY_AT_3AM)
  async cleanupExpiredNodes(): Promise<void> {
    if (!this.neo4j.isAvailable()) return;

    try {
      let totalDeleted = 0;
      while (true) {
        const result = await this.neo4j.runWriteQuery(`
          MATCH (n)
          WHERE n.expiresAt IS NOT NULL AND n.expiresAt < datetime()
          WITH n LIMIT 500
          DETACH DELETE n
          RETURN count(*) AS deleted
        `);

        const deleted = result.records[0]?.get('deleted')?.toNumber?.() ?? 0;
        totalDeleted += deleted;

        if (deleted === 0) break;
      }

      if (totalDeleted > 0) {
        this.logger.log(`Memory cleanup: removed ${totalDeleted} expired nodes`);
      }
    } catch (error) {
      this.logger.error('Memory cleanup failed', error);
    }
  }

  /**
   * Promote a short-term memory to long-term when it's referenced.
   * Called when USED_CONTEXT relationship is created.
   */
  async promoteToLongTerm(nodeId: string): Promise<void> {
    if (!this.neo4j.isAvailable()) return;

    try {
      await this.neo4j.runWriteQuery(
        `
        MATCH (n {id: $nodeId})
        WHERE n.memoryTier = 'short'
        SET n.memoryTier = 'long',
            n.memoryWeight = $weight,
            n.expiresAt = datetime() + duration($ttl)
        `,
        {
          nodeId,
          weight: PROMOTION_WEIGHT,
          ttl: `P${LONG_TERM_DAYS}D`,
        },
      );
    } catch (error) {
      this.logger.error(`Failed to promote node ${nodeId}`, error);
    }
  }

  /**
   * Recalculate weights for topic nodes based on mention frequency.
   * Runs weekly.
   */
  @Cron(CronExpression.EVERY_WEEK)
  async recalculateTopicWeights(): Promise<void> {
    if (!this.neo4j.isAvailable()) return;

    try {
      await this.neo4j.runWriteQuery(`
        MATCH (t:Topic)<-[:DISCUSSED]-(m:Meeting)
        WITH t, count(m) AS mentions
        WITH t, mentions,
             CASE
               WHEN mentions >= 5 THEN 0.9
               WHEN mentions >= 3 THEN 0.7
               WHEN mentions >= 2 THEN 0.5
               ELSE 0.3
             END AS newWeight
        SET t.memoryWeight = newWeight,
            t.memoryTier = CASE WHEN newWeight >= 0.6 THEN 'long' ELSE 'short' END,
            t.expiresAt = CASE
              WHEN newWeight >= 0.6 THEN datetime() + duration('P120D')
              ELSE datetime() + duration('P10D')
            END
      `);

      this.logger.log('Topic weights recalculated');
    } catch (error) {
      this.logger.error('Topic weight recalculation failed', error);
    }
  }
}
