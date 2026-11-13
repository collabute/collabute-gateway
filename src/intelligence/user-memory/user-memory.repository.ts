import { Injectable } from '@nestjs/common';
import {
  and,
  count,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lte,
  or,
  sql,
  type SQL,
} from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DrizzleService } from '@/database/drizzle.service';
import type * as schema from '@/database/schema';
import {
  user,
  userMemories,
  userMemoryLegacyTombstones,
  type NewUserMemory,
  type UserMemory,
  type UserMemoryTombstoneReason,
} from '@/database/schema';

type Database = NodePgDatabase<typeof schema>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type UserMemoryDb = Database | Transaction;

/** Postgres text-search configuration for memory keyword matching. */
const TEXT_SEARCH_CONFIG = 'english';
/** Upper bound on rows read for ranking; the per-user cap keeps users well below it. */
const MAX_CANDIDATES = 1_000;

/** Every column but `embedding`: reads never pull the 1536-float vector out of Postgres. */
const { embedding: embeddingColumn, ...memoryColumns } = getTableColumns(userMemories);

/** Cosine similarity (1 = same direction) between a row's embedding and `embedding`. */
function similarityTo(embedding: number[]): SQL<number> {
  return sql<number>`1 - (${embeddingColumn} <=> ${JSON.stringify(embedding)}::vector)`.mapWith(
    Number,
  );
}

/**
 * Rows whose similarity is a real number. A zero vector on either side makes
 * the cosine distance NaN, and Postgres sorts NaN above every number (and
 * counts it >= any threshold), so those rows are left out.
 */
function finiteSimilarity(similarity: SQL<number>): SQL {
  return sql`${similarity} <> 'NaN'::double precision`;
}

/** A memory without its body, plus how well it matches the request's keywords. */
export interface UserMemoryCandidate {
  id: string;
  name: string;
  description: string;
  type: string;
  confidence: number;
  lastReferencedAt: Date;
  keywordRank: number;
}

/** A memory with an embedding, and how close in meaning it is to a query. */
export interface UserMemorySimilarity {
  id: string;
  name: string;
  description: string;
  type: string;
  /** Cosine similarity of the two embeddings, -1..1 (in practice 0..1). */
  similarity: number;
}

/**
 * The organization a read or write is made for. Memories learned in that org
 * and memories with no org are visible; `null` means the org is unknown and
 * every memory of the user is visible.
 */
export type MemoryOrgScope = string | null;

/** Rows removed by one cap pass: expired ones, then the least recently used past the cap. */
export interface CapResult {
  expired: number;
  evicted: number;
}

/**
 * What UserMemoryService needs from storage. Every call is scoped to one user,
 * except setEmbedding, which addresses one row by id.
 */
export interface UserMemoryStore {
  /** Runs `fn` in a transaction holding a per-user lock, so writes for one user never interleave. */
  withUserLock<T>(userId: string, fn: (store: UserMemoryStore) => Promise<T>): Promise<T>;
  findByFingerprint(
    userId: string,
    org: MemoryOrgScope,
    fingerprint: string,
  ): Promise<UserMemory | null>;
  /**
   * The active memory of this type closest in meaning to `embedding`, if its
   * cosine similarity is at least `minSimilarity`, among memories of exactly
   * the org scope `org`: that org's memories, or with `null` only those of no
   * org. Unlike the reads, a no-org memory never matches an org's request, so
   * a merge can't carry one org's text into a memory every org sees.
   * Memories without an embedding never match.
   */
  findSimilar(
    userId: string,
    org: MemoryOrgScope,
    type: string,
    embedding: number[],
    minSimilarity: number,
    now: Date,
  ): Promise<UserMemory | null>;
  /**
   * Every active memory that has an embedding, with its similarity to
   * `embedding`, unordered; rows whose similarity isn't a number are left out.
   */
  listSimilarities(
    userId: string,
    org: MemoryOrgScope,
    embedding: number[],
    now: Date,
  ): Promise<UserMemorySimilarity[]>;
  findByName(userId: string, org: MemoryOrgScope, name: string): Promise<UserMemory | null>;
  /** Names equal to `base` or starting with `base-`. */
  namesLike(userId: string, base: string): Promise<string[]>;
  insert(row: NewUserMemory): Promise<UserMemory>;
  update(userId: string, id: string, patch: Partial<NewUserMemory>): Promise<void>;
  /**
   * Deletes expired memories, then all but the `cap` most recently used
   * (by last use, then last change), across every org of the user.
   */
  enforceCap(userId: string, cap: number, now: Date): Promise<CapResult>;
  /** Active memories, without bodies, ranked against `keywordQuery` (websearch syntax) when given. */
  listCandidates(
    userId: string,
    org: MemoryOrgScope,
    keywordQuery: string | null,
    now: Date,
  ): Promise<UserMemoryCandidate[]>;
  getByIds(userId: string, ids: string[]): Promise<UserMemory[]>;
  touch(userId: string, ids: string[], at: Date): Promise<void>;
  /** Every memory from one chat, whatever its org: chat ids are unique. */
  deleteByConversation(userId: string, conversationId: string): Promise<number>;
  deleteByName(userId: string, org: MemoryOrgScope, name: string): Promise<boolean>;
  /**
   * Sets the embedding of `memory` unless the row has one already or its
   * title, description or body changed since it was read, keeping
   * `updated_at`. Returns whether it wrote.
   */
  setEmbedding(memory: MemoryMissingEmbedding, embedding: number[]): Promise<boolean>;
}

/** A copied memory still active in Postgres and untouched since the copy. */
export interface ActiveLegacyMemory {
  userId: string;
  legacyMemgraphId: string;
}

/**
 * What the one-off Memgraph copy used from storage. The copy has run and its
 * tooling is removed; nothing in the gateway calls these any more.
 */
export interface LegacyMemoryCopyTarget {
  withUserLock<T>(
    userId: string,
    fn: (store: UserMemoryStore & LegacyMemoryCopyTarget) => Promise<T>,
  ): Promise<T>;
  existingUserIds(userIds: string[]): Promise<Set<string>>;
  /** Legacy ids that have a row in `user_memories`, active or not. */
  legacyIdsPresent(legacyIds: string[]): Promise<Set<string>>;
  /** Legacy ids removed from `user_memories` after they were copied. */
  tombstonedLegacyIds(legacyIds: string[]): Promise<Set<string>>;
  /** Inserts unless a row already has this `legacyMemgraphId`. Returns whether it inserted. */
  insertLegacy(row: NewUserMemory & { legacyMemgraphId: string }): Promise<boolean>;
  /** Active memories per user, copied or not. */
  countActiveByUser(userIds: string[], now: Date): Promise<Map<string, number>>;
  /** Every copied memory still active and untouched since the copy (see untouchedLegacy). */
  listUntouchedLegacy(now: Date): Promise<ActiveLegacyMemory[]>;
  /**
   * Deletes the user's rows copied from these Memgraph ids, tombstoning them,
   * unless they changed since the copy. Returns the legacy ids deleted.
   */
  deleteUntouchedLegacy(
    userId: string,
    legacyIds: string[],
    reason: UserMemoryTombstoneReason,
  ): Promise<string[]>;
}

/** A memory still waiting for its embedding, with the text it is made from. */
export interface MemoryMissingEmbedding {
  id: string;
  title: string;
  description: string;
  body: string;
}

/** What the embedding backfill needs from storage. Spans every user. */
export interface MemoryEmbeddingBackfillTarget extends Pick<UserMemoryStore, 'setEmbedding'> {
  countMissingEmbeddings(): Promise<number>;
  /** Up to `limit` memories with no embedding and an id after `afterId`, by id. */
  listMissingEmbeddings(afterId: string | null, limit: number): Promise<MemoryMissingEmbedding[]>;
}

/**
 * Copied rows nothing has changed since the copy: the copy writes
 * `updated_at = created_at`, and `update()` (a write to an existing name or
 * fingerprint, or a memory re-learned in a newer chat) bumps `updated_at`.
 * The source doesn't matter: chat extraction can label a memory
 * `user_explicit`, and forget-conversation deletes its node all the same.
 */
function untouchedLegacy() {
  return and(
    isNotNull(userMemories.legacyMemgraphId),
    eq(userMemories.updatedAt, userMemories.createdAt),
  );
}

function activeAt(now: Date) {
  return or(isNull(userMemories.expiresAt), gt(userMemories.expiresAt, now));
}

/** `organization_id IS NULL OR organization_id = :org`, or no filter when the org is unknown. */
function visibleTo(org: MemoryOrgScope): SQL | undefined {
  if (org === null) return undefined;
  return or(isNull(userMemories.organizationId), eq(userMemories.organizationId, org));
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export class DrizzleUserMemoryStore
  implements UserMemoryStore, LegacyMemoryCopyTarget, MemoryEmbeddingBackfillTarget
{
  constructor(private readonly getDb: () => UserMemoryDb) {}

  private get db(): UserMemoryDb {
    return this.getDb();
  }

  async withUserLock<T>(
    userId: string,
    fn: (store: UserMemoryStore & LegacyMemoryCopyTarget) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`user_memories:${userId}`}))`);
      return fn(new DrizzleUserMemoryStore(() => tx));
    });
  }

  async findByFingerprint(
    userId: string,
    org: MemoryOrgScope,
    fingerprint: string,
  ): Promise<UserMemory | null> {
    const [row] = await this.db
      .select(memoryColumns)
      .from(userMemories)
      .where(
        and(
          eq(userMemories.userId, userId),
          visibleTo(org),
          eq(userMemories.contentFingerprint, fingerprint),
        ),
      )
      .orderBy(desc(userMemories.updatedAt))
      .limit(1);
    return row ?? null;
  }

  // Both queries below compute the exact distance for every row of one user
  // (at most the per-user cap). If a vector index is ever added, keep it from
  // serving these: an approximate scan takes the nearest rows across all
  // users first and filters by user after, which can miss a user's rows.
  async findSimilar(
    userId: string,
    org: MemoryOrgScope,
    type: string,
    embedding: number[],
    minSimilarity: number,
    now: Date,
  ): Promise<UserMemory | null> {
    const similarity = similarityTo(embedding);
    const [row] = await this.db
      .select(memoryColumns)
      .from(userMemories)
      .where(
        and(
          eq(userMemories.userId, userId),
          org === null ? isNull(userMemories.organizationId) : eq(userMemories.organizationId, org),
          eq(userMemories.type, type),
          activeAt(now),
          isNotNull(embeddingColumn),
          finiteSimilarity(similarity),
          sql`${similarity} >= ${minSimilarity}`,
        ),
      )
      .orderBy(desc(similarity), desc(userMemories.updatedAt))
      .limit(1);
    return row ?? null;
  }

  async listSimilarities(
    userId: string,
    org: MemoryOrgScope,
    embedding: number[],
    now: Date,
  ): Promise<UserMemorySimilarity[]> {
    const similarity = similarityTo(embedding);
    return this.db
      .select({
        id: userMemories.id,
        name: userMemories.name,
        description: userMemories.description,
        type: userMemories.type,
        similarity,
      })
      .from(userMemories)
      .where(
        and(
          eq(userMemories.userId, userId),
          visibleTo(org),
          activeAt(now),
          isNotNull(embeddingColumn),
          finiteSimilarity(similarity),
        ),
      )
      .limit(MAX_CANDIDATES);
  }

  async findByName(userId: string, org: MemoryOrgScope, name: string): Promise<UserMemory | null> {
    const [row] = await this.db
      .select(memoryColumns)
      .from(userMemories)
      .where(and(eq(userMemories.userId, userId), visibleTo(org), eq(userMemories.name, name)))
      .limit(1);
    return row ?? null;
  }

  async namesLike(userId: string, base: string): Promise<string[]> {
    const rows = await this.db
      .select({ name: userMemories.name })
      .from(userMemories)
      .where(
        and(
          eq(userMemories.userId, userId),
          or(eq(userMemories.name, base), like(userMemories.name, `${escapeLike(base)}-%`)),
        ),
      );
    return rows.map((row) => row.name);
  }

  async insert(row: NewUserMemory): Promise<UserMemory> {
    const [inserted] = await this.db.insert(userMemories).values(row).returning(memoryColumns);
    return inserted;
  }

  async update(userId: string, id: string, patch: Partial<NewUserMemory>): Promise<void> {
    await this.db
      .update(userMemories)
      .set(patch)
      .where(and(eq(userMemories.userId, userId), eq(userMemories.id, id)));
  }

  async enforceCap(userId: string, cap: number, now: Date): Promise<CapResult> {
    const expired = (
      await this.deleteWithTombstones(
        and(
          eq(userMemories.userId, userId),
          isNotNull(userMemories.expiresAt),
          lte(userMemories.expiresAt, now),
        ),
        'expired',
      )
    ).length;

    const beyondCap = this.db
      .select({ id: userMemories.id })
      .from(userMemories)
      .where(eq(userMemories.userId, userId))
      .orderBy(
        desc(userMemories.lastReferencedAt),
        desc(userMemories.updatedAt),
        desc(userMemories.id),
      )
      .offset(cap);
    const evicted = (
      await this.deleteWithTombstones(
        and(eq(userMemories.userId, userId), inArray(userMemories.id, beyondCap)),
        'evicted',
      )
    ).length;

    return { expired, evicted };
  }

  async listCandidates(
    userId: string,
    org: MemoryOrgScope,
    keywordQuery: string | null,
    now: Date,
  ): Promise<UserMemoryCandidate[]> {
    const keywordRank = keywordQuery
      ? sql<number>`(
          SELECT CASE WHEN doc @@ q THEN ts_rank(doc, q) ELSE 0 END
          FROM to_tsvector(${TEXT_SEARCH_CONFIG}::regconfig,
                 ${userMemories.title} || ' ' || ${userMemories.description} || ' ' || ${userMemories.body}) AS doc,
               websearch_to_tsquery(${TEXT_SEARCH_CONFIG}::regconfig, ${keywordQuery}) AS q
        )`.mapWith(Number)
      : sql<number>`0`.mapWith(Number);

    return this.db
      .select({
        id: userMemories.id,
        name: userMemories.name,
        description: userMemories.description,
        type: userMemories.type,
        confidence: userMemories.confidence,
        lastReferencedAt: userMemories.lastReferencedAt,
        keywordRank,
      })
      .from(userMemories)
      .where(and(eq(userMemories.userId, userId), visibleTo(org), activeAt(now)))
      .orderBy(desc(userMemories.lastReferencedAt), desc(userMemories.id))
      .limit(MAX_CANDIDATES);
  }

  async getByIds(userId: string, ids: string[]): Promise<UserMemory[]> {
    if (ids.length === 0) return [];
    return this.db
      .select(memoryColumns)
      .from(userMemories)
      .where(and(eq(userMemories.userId, userId), inArray(userMemories.id, ids)));
  }

  async touch(userId: string, ids: string[], at: Date): Promise<void> {
    if (ids.length === 0) return;
    // Raw set so `updated_at` keeps meaning "content last changed".
    await this.db
      .update(userMemories)
      .set({ lastReferencedAt: at, updatedAt: sql`${userMemories.updatedAt}` })
      .where(and(eq(userMemories.userId, userId), inArray(userMemories.id, ids)));
  }

  async deleteByConversation(userId: string, conversationId: string): Promise<number> {
    const deleted = await this.deleteWithTombstones(
      and(eq(userMemories.userId, userId), eq(userMemories.conversationId, conversationId)),
      'forgotten',
    );
    return deleted.length;
  }

  async deleteByName(userId: string, org: MemoryOrgScope, name: string): Promise<boolean> {
    const deleted = await this.deleteWithTombstones(
      and(eq(userMemories.userId, userId), visibleTo(org), eq(userMemories.name, name)),
      'deleted',
    );
    return deleted.length > 0;
  }

  /**
   * Deletes the matching rows and, in the same transaction, tombstones the
   * Memgraph ids of those that were copied (see LegacyMemoryCopyTarget).
   * Returns the rows deleted.
   */
  private async deleteWithTombstones(
    where: SQL | undefined,
    reason: UserMemoryTombstoneReason,
  ): Promise<Array<{ userId: string; legacyMemgraphId: string | null }>> {
    return this.db.transaction(async (tx) => {
      const deleted = await tx.delete(userMemories).where(where).returning({
        userId: userMemories.userId,
        legacyMemgraphId: userMemories.legacyMemgraphId,
      });
      const tombstones = deleted.flatMap((row) =>
        row.legacyMemgraphId
          ? [{ legacyMemgraphId: row.legacyMemgraphId, userId: row.userId, reason }]
          : [],
      );
      if (tombstones.length > 0) {
        await tx.insert(userMemoryLegacyTombstones).values(tombstones).onConflictDoNothing();
      }
      return deleted;
    });
  }

  async existingUserIds(userIds: string[]): Promise<Set<string>> {
    if (userIds.length === 0) return new Set();
    const rows = await this.db.select({ id: user.id }).from(user).where(inArray(user.id, userIds));
    return new Set(rows.map((row) => row.id));
  }

  async legacyIdsPresent(legacyIds: string[]): Promise<Set<string>> {
    if (legacyIds.length === 0) return new Set();
    const rows = await this.db
      .select({ legacyMemgraphId: userMemories.legacyMemgraphId })
      .from(userMemories)
      .where(inArray(userMemories.legacyMemgraphId, legacyIds));
    return new Set(rows.flatMap((row) => (row.legacyMemgraphId ? [row.legacyMemgraphId] : [])));
  }

  async tombstonedLegacyIds(legacyIds: string[]): Promise<Set<string>> {
    if (legacyIds.length === 0) return new Set();
    const rows = await this.db
      .select({ legacyMemgraphId: userMemoryLegacyTombstones.legacyMemgraphId })
      .from(userMemoryLegacyTombstones)
      .where(inArray(userMemoryLegacyTombstones.legacyMemgraphId, legacyIds));
    return new Set(rows.map((row) => row.legacyMemgraphId));
  }

  async insertLegacy(row: NewUserMemory & { legacyMemgraphId: string }): Promise<boolean> {
    const inserted = await this.db
      .insert(userMemories)
      .values(row)
      .onConflictDoNothing({ target: userMemories.legacyMemgraphId })
      .returning({ id: userMemories.id });
    return inserted.length > 0;
  }

  async countActiveByUser(userIds: string[], now: Date): Promise<Map<string, number>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.db
      .select({ userId: userMemories.userId, total: count() })
      .from(userMemories)
      .where(and(inArray(userMemories.userId, userIds), activeAt(now)))
      .groupBy(userMemories.userId);
    return new Map(rows.map((row) => [row.userId, Number(row.total)]));
  }

  async deleteUntouchedLegacy(
    userId: string,
    legacyIds: string[],
    reason: UserMemoryTombstoneReason,
  ): Promise<string[]> {
    if (legacyIds.length === 0) return [];
    const deleted = await this.deleteWithTombstones(
      and(
        eq(userMemories.userId, userId),
        inArray(userMemories.legacyMemgraphId, legacyIds),
        untouchedLegacy(),
      ),
      reason,
    );
    return deleted.flatMap((row) => (row.legacyMemgraphId ? [row.legacyMemgraphId] : []));
  }

  async listUntouchedLegacy(now: Date): Promise<ActiveLegacyMemory[]> {
    const rows = await this.db
      .select({ userId: userMemories.userId, legacyMemgraphId: userMemories.legacyMemgraphId })
      .from(userMemories)
      .where(and(untouchedLegacy(), activeAt(now)))
      .orderBy(userMemories.userId, userMemories.legacyMemgraphId);
    return rows.flatMap((row) =>
      row.legacyMemgraphId ? [{ userId: row.userId, legacyMemgraphId: row.legacyMemgraphId }] : [],
    );
  }

  async countMissingEmbeddings(): Promise<number> {
    const [row] = await this.db
      .select({ total: count() })
      .from(userMemories)
      .where(isNull(embeddingColumn));
    return Number(row?.total ?? 0);
  }

  async listMissingEmbeddings(
    afterId: string | null,
    limit: number,
  ): Promise<MemoryMissingEmbedding[]> {
    return this.db
      .select({
        id: userMemories.id,
        title: userMemories.title,
        description: userMemories.description,
        body: userMemories.body,
      })
      .from(userMemories)
      .where(and(isNull(embeddingColumn), afterId ? gt(userMemories.id, afterId) : undefined))
      .orderBy(userMemories.id)
      .limit(limit);
  }

  async setEmbedding(memory: MemoryMissingEmbedding, embedding: number[]): Promise<boolean> {
    // Raw set so `updated_at` keeps meaning "content last changed".
    const updated = await this.db
      .update(userMemories)
      .set({ embedding, updatedAt: sql`${userMemories.updatedAt}` })
      .where(
        and(
          eq(userMemories.id, memory.id),
          isNull(embeddingColumn),
          // The text compared, not `updated_at`: a JS Date drops its microseconds.
          eq(userMemories.title, memory.title),
          eq(userMemories.description, memory.description),
          eq(userMemories.body, memory.body),
        ),
      )
      .returning({ id: userMemories.id });
    return updated.length > 0;
  }
}

@Injectable()
export class UserMemoryRepository extends DrizzleUserMemoryStore {
  constructor(drizzle: DrizzleService) {
    super(() => drizzle.db);
  }
}
