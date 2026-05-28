import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { GraphDbService } from '../graph-db.service';
import { EmbeddingService } from './embedding.service';
import type { MemoryTier } from '../interfaces';

/** Duration constants */
const LONG_TERM_DAYS = 120;
const SHORT_TERM_DAYS = 10;
const PROMOTION_WEIGHT = 0.7;
const EMBEDDING_REFRESH_BATCH_SIZE = 20;
const EMBEDDING_REFRESH_LIMIT = 80;

interface MemoryAssignment {
  weight: number;
  tier: MemoryTier;
  expiresAt: string; // Graph duration expression e.g. 'P120D'
}

@Injectable()
export class MemoryLifecycleService {
  private readonly logger = new Logger(MemoryLifecycleService.name);

  constructor(
    private readonly graphDb: GraphDbService,
    private readonly embedding: EmbeddingService,
  ) {}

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
    if (!this.graphDb.isAvailable()) return;

    try {
      let totalDeleted = 0;
      while (true) {
        const result = await this.graphDb.runWriteQuery(`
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
    if (!this.graphDb.isAvailable()) return;

    try {
      await this.graphDb.runWriteQuery(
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
    if (!this.graphDb.isAvailable()) return;

    try {
      await this.graphDb.runWriteQuery(`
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

  /**
   * Daily hygiene: normalize aliases/keys and mark duplicate entities.
   * Runs at 2 AM every day.
   */
  @Cron(CronExpression.EVERY_DAY_AT_2AM)
  async normalizeAliasesAndDedupeEntities(): Promise<void> {
    if (!this.graphDb.isAvailable()) return;

    try {
      await this.graphDb.runWriteQuery(
        `
        MATCH (n)
        WHERE ANY(label IN labels(n) WHERE label IN ['Meeting','Decision','Topic','Task','Outcome','Feedback'])
          AND coalesce(n.archived, false) = false
        WITH n, trim(toLower(coalesce(n.title, n.name, ''))) AS normalizedName
        WHERE normalizedName <> ''
        SET n.normalizedName = normalizedName,
            n.aliases = CASE
              WHEN n.aliases IS NULL THEN [normalizedName]
              WHEN ANY(a IN n.aliases WHERE trim(toLower(a)) = normalizedName) THEN n.aliases
              ELSE n.aliases + normalizedName
            END,
            n.aliasesNormalized = [a IN coalesce(n.aliases, []) | trim(toLower(a))]
        `,
      );

      const dedupeResult = await this.graphDb.runWriteQuery(
        `
        MATCH (n)
        WHERE ANY(label IN labels(n) WHERE label IN ['Meeting','Decision','Topic','Task','Outcome','Feedback'])
          AND n.organizationId IS NOT NULL
          AND coalesce(n.normalizedName, '') <> ''
          AND coalesce(n.archived, false) = false
        WITH n.organizationId AS orgId, labels(n)[0] AS label, n.normalizedName AS key, collect(n) AS nodes
        WHERE size(nodes) > 1
        UNWIND nodes AS node
        WITH orgId, label, key, node
        ORDER BY coalesce(node.memoryWeight, 0.0) DESC, coalesce(node.updatedAt, node.createdAt, datetime()) DESC
        WITH orgId, label, key, collect(node) AS sorted
        WITH sorted[0] AS canonical, sorted[1..] AS duplicates
        UNWIND duplicates AS dup
        MERGE (dup)-[:DUPLICATE_OF]->(canonical)
        SET dup.archived = true,
            dup.archivedReason = 'entity_dedupe',
            dup.archivedAt = datetime(),
            dup.memoryWeight = coalesce(dup.memoryWeight, 0.3) * 0.5
        RETURN count(dup) AS archivedDuplicates
        `,
      );

      const archived = dedupeResult.records[0]?.get('archivedDuplicates')?.toNumber?.() ?? 0;
      if (archived > 0) {
        this.logger.log(`Entity hygiene: archived ${archived} duplicates`);
      }
    } catch (error) {
      this.logger.error('Alias normalization / dedupe failed', error);
    }
  }

  /**
   * Ingest completeness guard: backfill required ownership/timestamp metadata.
   * Runs daily at 1 AM.
   */
  @Cron(CronExpression.EVERY_DAY_AT_1AM)
  async backfillRequiredMetadata(): Promise<void> {
    if (!this.graphDb.isAvailable()) return;

    try {
      const result = await this.graphDb.runWriteQuery(
        `
        MATCH (n)
        WHERE ANY(label IN labels(n) WHERE label IN ['Meeting','Decision','Task','Feedback','Outcome'])
          AND coalesce(n.archived, false) = false
        SET n.createdAt = coalesce(n.createdAt, datetime()),
            n.updatedAt = coalesce(n.updatedAt, n.createdAt),
            n.ownerId = coalesce(n.ownerId, n.userId, n.madeByUserId)
        RETURN count(n) AS touched
        `,
      );

      const touched = result.records[0]?.get('touched')?.toNumber?.() ?? 0;
      if (touched > 0) {
        this.logger.log(`Ingest completeness backfill touched ${touched} nodes`);
      }
    } catch (error) {
      this.logger.error('Ingest completeness backfill failed', error);
    }
  }

  /**
   * Apply staleness decay and archive very old short-term nodes.
   * Runs daily at 4 AM.
   */
  @Cron(CronExpression.EVERY_DAY_AT_4AM)
  async applyStaleNodeDecay(): Promise<void> {
    if (!this.graphDb.isAvailable()) return;

    try {
      const decayResult = await this.graphDb.runWriteQuery(
        `
        MATCH (n)
        WHERE ANY(label IN labels(n) WHERE label IN ['Meeting','Decision','Topic','Task','Outcome','Feedback'])
          AND coalesce(n.archived, false) = false
        WITH n, duration.between(coalesce(n.updatedAt, n.createdAt, datetime()), datetime()).days AS ageDays
        WITH n, ageDays,
             CASE
               WHEN ageDays < 30 THEN 1.0
               ELSE exp(-toFloat(ageDays) / 60.0)
             END AS decayFactor
        SET n.memoryWeight = round((coalesce(n.memoryWeight, 0.5) * decayFactor) * 1000) / 1000,
            n.lastDecayAt = datetime()
        RETURN count(n) AS decayed
        `,
      );

      const archiveResult = await this.graphDb.runWriteQuery(
        `
        MATCH (n)
        WHERE ANY(label IN labels(n) WHERE label IN ['Meeting','Decision','Topic','Task','Outcome','Feedback'])
          AND coalesce(n.archived, false) = false
          AND coalesce(n.memoryTier, 'short') = 'short'
          AND duration.between(coalesce(n.updatedAt, n.createdAt, datetime()), datetime()).days >= 180
        SET n.archived = true,
            n.archivedReason = 'stale_decay',
            n.archivedAt = datetime()
        RETURN count(n) AS archived
        `,
      );

      const decayed = decayResult.records[0]?.get('decayed')?.toNumber?.() ?? 0;
      const archived = archiveResult.records[0]?.get('archived')?.toNumber?.() ?? 0;
      if (decayed > 0 || archived > 0) {
        this.logger.log(`Stale-node hygiene: decayed=${decayed}, archived=${archived}`);
      }
    } catch (error) {
      this.logger.error('Stale-node decay failed', error);
    }
  }

  /**
   * Refresh embeddings for new or changed nodes.
   * Runs every 6 hours.
   */
  @Cron(CronExpression.EVERY_6_HOURS)
  async refreshEmbeddingsForChangedNodes(): Promise<void> {
    if (!this.graphDb.isAvailable()) return;
    if (!this.embedding.isAvailable()) {
      this.logger.warn('Embedding refresh skipped: embedding service unavailable');
      return;
    }

    try {
      const result = await this.graphDb.runQuery(
        `
        MATCH (n)
        WHERE ANY(label IN labels(n) WHERE label IN ['Meeting','Decision','Topic','Task','Outcome','Feedback'])
          AND coalesce(n.archived, false) = false
          AND n.organizationId IS NOT NULL
          AND (
            n.embedding IS NULL
            OR n.embeddingUpdatedAt IS NULL
            OR (n.updatedAt IS NOT NULL AND n.embeddingUpdatedAt < n.updatedAt)
          )
        WITH n, trim(coalesce(n.summary, n.description, n.text, n.title, n.name, '')) AS content
        WHERE content <> ''
        RETURN n.id AS id, content
        LIMIT $limit
        `,
        { limit: EMBEDDING_REFRESH_LIMIT },
      );

      const pending = result.records
        .map((record) => ({
          id: String(record.get('id')),
          content: String(record.get('content') ?? ''),
        }))
        .filter((item) => item.content.length > 0);

      if (pending.length === 0) {
        return;
      }

      let refreshed = 0;
      for (let i = 0; i < pending.length; i += EMBEDDING_REFRESH_BATCH_SIZE) {
        const batch = pending.slice(i, i + EMBEDDING_REFRESH_BATCH_SIZE);
        const embeddings = await this.embedding.embedBatch(batch.map((item) => item.content));

        for (let idx = 0; idx < batch.length; idx++) {
          const item = batch[idx];
          const embedding = embeddings[idx];
          if (!embedding) continue;

          await this.graphDb.runWriteQuery(
            `
            MATCH (n {id: $id})
            SET n.embedding = $embedding,
                n.embeddingUpdatedAt = datetime()
            `,
            {
              id: item.id,
              embedding,
            },
          );
          refreshed += 1;
        }
      }

      if (refreshed > 0) {
        this.logger.log(`Embedding refresh updated ${refreshed} nodes`);
      }
    } catch (error) {
      this.logger.error('Embedding refresh job failed', error);
    }
  }
}
