import { Injectable } from '@nestjs/common';
import {
  and,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  like,
  lte,
  or,
  sql,
} from 'drizzle-orm';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import { DrizzleService } from '@/database/drizzle.service';
import type * as schema from '@/database/schema';
import { user, userMemories, type NewUserMemory, type UserMemory } from '@/database/schema';

type Database = NodePgDatabase<typeof schema>;
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];
export type UserMemoryDb = Database | Transaction;

/** Postgres text-search configuration for memory keyword matching. */
const TEXT_SEARCH_CONFIG = 'english';
/** Upper bound on rows read for ranking; the per-user cap keeps users well below it. */
const MAX_CANDIDATES = 1_000;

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

/** What UserMemoryService needs from storage. Every call is scoped to one user. */
export interface UserMemoryStore {
  /** Runs `fn` in a transaction holding a per-user lock, so writes for one user never interleave. */
  withUserLock<T>(userId: string, fn: (store: UserMemoryStore) => Promise<T>): Promise<T>;
  findByFingerprint(userId: string, fingerprint: string): Promise<UserMemory | null>;
  findByName(userId: string, name: string): Promise<UserMemory | null>;
  /** Names equal to `base` or starting with `base-`. */
  namesLike(userId: string, base: string): Promise<string[]>;
  insert(row: NewUserMemory): Promise<UserMemory>;
  update(userId: string, id: string, patch: Partial<NewUserMemory>): Promise<void>;
  /** Deletes expired memories, then all but the `cap` most recently used. Returns rows deleted. */
  enforceCap(userId: string, cap: number, now: Date): Promise<number>;
  /** Active memories, without bodies, ranked against `keywordQuery` (websearch syntax) when given. */
  listCandidates(
    userId: string,
    keywordQuery: string | null,
    now: Date,
  ): Promise<UserMemoryCandidate[]>;
  getByIds(userId: string, ids: string[]): Promise<UserMemory[]>;
  touch(userId: string, ids: string[], at: Date): Promise<void>;
  deleteByConversation(userId: string, conversationId: string): Promise<number>;
  deleteByName(userId: string, name: string): Promise<boolean>;
}

/** What the one-off Memgraph copy needs from storage. */
export interface LegacyMemoryCopyTarget {
  withUserLock<T>(
    userId: string,
    fn: (store: UserMemoryStore & LegacyMemoryCopyTarget) => Promise<T>,
  ): Promise<T>;
  existingUserIds(userIds: string[]): Promise<Set<string>>;
  legacyIdsPresent(legacyIds: string[]): Promise<Set<string>>;
  /** Inserts unless a row already has this `legacyMemgraphId`. Returns whether it inserted. */
  insertLegacy(row: NewUserMemory & { legacyMemgraphId: string }): Promise<boolean>;
  /** Copied memories still active, per user. */
  countActiveLegacyByUser(userIds: string[], now: Date): Promise<Map<string, number>>;
}

function activeAt(now: Date) {
  return or(isNull(userMemories.expiresAt), gt(userMemories.expiresAt, now));
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

export class DrizzleUserMemoryStore implements UserMemoryStore, LegacyMemoryCopyTarget {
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

  async findByFingerprint(userId: string, fingerprint: string): Promise<UserMemory | null> {
    const [row] = await this.db
      .select()
      .from(userMemories)
      .where(and(eq(userMemories.userId, userId), eq(userMemories.contentFingerprint, fingerprint)))
      .orderBy(desc(userMemories.updatedAt))
      .limit(1);
    return row ?? null;
  }

  async findByName(userId: string, name: string): Promise<UserMemory | null> {
    const [row] = await this.db
      .select()
      .from(userMemories)
      .where(and(eq(userMemories.userId, userId), eq(userMemories.name, name)))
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
    const [inserted] = await this.db.insert(userMemories).values(row).returning();
    return inserted;
  }

  async update(userId: string, id: string, patch: Partial<NewUserMemory>): Promise<void> {
    await this.db
      .update(userMemories)
      .set(patch)
      .where(and(eq(userMemories.userId, userId), eq(userMemories.id, id)));
  }

  async enforceCap(userId: string, cap: number, now: Date): Promise<number> {
    const expired = await this.db
      .delete(userMemories)
      .where(
        and(
          eq(userMemories.userId, userId),
          isNotNull(userMemories.expiresAt),
          lte(userMemories.expiresAt, now),
        ),
      )
      .returning({ id: userMemories.id });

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
    const evicted = await this.db
      .delete(userMemories)
      .where(and(eq(userMemories.userId, userId), inArray(userMemories.id, beyondCap)))
      .returning({ id: userMemories.id });

    return expired.length + evicted.length;
  }

  async listCandidates(
    userId: string,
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
      .where(and(eq(userMemories.userId, userId), activeAt(now)))
      .orderBy(desc(userMemories.lastReferencedAt), desc(userMemories.id))
      .limit(MAX_CANDIDATES);
  }

  async getByIds(userId: string, ids: string[]): Promise<UserMemory[]> {
    if (ids.length === 0) return [];
    return this.db
      .select()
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
    const deleted = await this.db
      .delete(userMemories)
      .where(and(eq(userMemories.userId, userId), eq(userMemories.conversationId, conversationId)))
      .returning({ id: userMemories.id });
    return deleted.length;
  }

  async deleteByName(userId: string, name: string): Promise<boolean> {
    const deleted = await this.db
      .delete(userMemories)
      .where(and(eq(userMemories.userId, userId), eq(userMemories.name, name)))
      .returning({ id: userMemories.id });
    return deleted.length > 0;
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

  async insertLegacy(row: NewUserMemory & { legacyMemgraphId: string }): Promise<boolean> {
    const inserted = await this.db
      .insert(userMemories)
      .values(row)
      .onConflictDoNothing({ target: userMemories.legacyMemgraphId })
      .returning({ id: userMemories.id });
    return inserted.length > 0;
  }

  async countActiveLegacyByUser(userIds: string[], now: Date): Promise<Map<string, number>> {
    if (userIds.length === 0) return new Map();
    const rows = await this.db
      .select({ userId: userMemories.userId, total: count() })
      .from(userMemories)
      .where(
        and(
          inArray(userMemories.userId, userIds),
          isNotNull(userMemories.legacyMemgraphId),
          activeAt(now),
        ),
      )
      .groupBy(userMemories.userId);
    return new Map(rows.map((row) => [row.userId, Number(row.total)]));
  }
}

@Injectable()
export class UserMemoryRepository extends DrizzleUserMemoryStore {
  constructor(drizzle: DrizzleService) {
    super(() => drizzle.db);
  }
}
