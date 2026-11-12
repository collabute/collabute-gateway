import type { NewUserMemory, UserMemory, UserMemoryTombstoneReason } from '@/database/schema';
import type {
  ActiveLegacyMemory,
  CapResult,
  LegacyMemoryCopyTarget,
  MemoryEmbeddingBackfillTarget,
  MemoryMissingEmbedding,
  MemoryOrgScope,
  UserMemoryCandidate,
  UserMemorySimilarity,
  UserMemoryStore,
} from '@/intelligence/user-memory/user-memory.repository';
import { normalizeMemoryText } from '@/intelligence/user-memory/user-memory.text';

/** A copied row unchanged since the copy, as the Drizzle store's untouchedLegacy(). */
function untouchedLegacy(row: UserMemory): boolean {
  return row.legacyMemgraphId !== null && row.updatedAt.getTime() === row.createdAt.getTime();
}

function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i += 1) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return dot / Math.sqrt(normA * normB);
}

/**
 * In-memory UserMemoryStore for unit tests. Mirrors the Drizzle store's
 * contract: per-user scoping, org visibility (the org's memories plus those
 * with no org), unique (user, name) and legacy id, active = not expired,
 * candidates newest-used first, and a tombstone for every deleted copied
 * memory. Keyword rank stands in for Postgres `ts_rank`: the share of query
 * terms found in the memory text. With `foreignKeys`, inserts for unknown
 * users fail like Postgres does (code 23503). Embeddings live apart from the
 * rows, as the Drizzle store never reads them back; similarity is cosine.
 */
export class FakeUserMemoryStore
  implements UserMemoryStore, LegacyMemoryCopyTarget, MemoryEmbeddingBackfillTarget
{
  rows: UserMemory[] = [];
  /** Embedding per row id; absent means NULL. */
  embeddings = new Map<string, number[]>();
  /** Every listSimilarities call, to check what read by meaning. */
  similarityReads: Array<{ userId: string; org: MemoryOrgScope }> = [];
  users = new Set<string>();
  lockedUsers: string[] = [];
  tombstones = new Map<string, { userId: string; reason: UserMemoryTombstoneReason }>();
  foreignKeys = false;
  /** Called before each insert, e.g. to delete a user mid-run. */
  beforeInsert?: (row: NewUserMemory) => void;
  private nextId = 1;

  constructor(users: string[] = []) {
    users.forEach((user) => this.users.add(user));
  }

  async withUserLock<T>(
    userId: string,
    fn: (store: UserMemoryStore & LegacyMemoryCopyTarget) => Promise<T>,
  ): Promise<T> {
    this.lockedUsers.push(userId);
    return fn(this);
  }

  async findByFingerprint(
    userId: string,
    org: MemoryOrgScope,
    fingerprint: string,
  ): Promise<UserMemory | null> {
    return (
      this.rows
        .filter(
          (row) =>
            row.userId === userId && visible(row, org) && row.contentFingerprint === fingerprint,
        )
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0] ?? null
    );
  }

  async findSimilar(
    userId: string,
    org: MemoryOrgScope,
    type: string,
    embedding: number[],
    minSimilarity: number,
    now: Date,
  ): Promise<UserMemory | null> {
    return (
      this.active(userId, now)
        // Exactly this org scope, as the Drizzle store: no-org rows don't match an org.
        .filter(
          (row) => row.organizationId === org && row.type === type && this.embeddings.has(row.id),
        )
        .map((row) => ({ row, similarity: cosine(this.embeddings.get(row.id)!, embedding) }))
        .filter(({ similarity }) => similarity >= minSimilarity)
        .sort(
          (a, b) =>
            b.similarity - a.similarity || b.row.updatedAt.getTime() - a.row.updatedAt.getTime(),
        )[0]?.row ?? null
    );
  }

  async listSimilarities(
    userId: string,
    org: MemoryOrgScope,
    embedding: number[],
    now: Date,
  ): Promise<UserMemorySimilarity[]> {
    this.similarityReads.push({ userId, org });
    return (
      this.active(userId, now)
        .filter((row) => visible(row, org) && this.embeddings.has(row.id))
        .map((row) => ({
          id: row.id,
          name: row.name,
          description: row.description,
          type: row.type,
          similarity: cosine(this.embeddings.get(row.id)!, embedding),
        }))
        // As the SQL: a zero vector makes the cosine NaN, and those rows are left out.
        .filter((row) => Number.isFinite(row.similarity))
    );
  }

  async findByName(userId: string, org: MemoryOrgScope, name: string): Promise<UserMemory | null> {
    return (
      this.rows.find((row) => row.userId === userId && visible(row, org) && row.name === name) ??
      null
    );
  }

  async namesLike(userId: string, base: string): Promise<string[]> {
    return this.rows
      .filter((row) => row.userId === userId)
      .map((row) => row.name)
      .filter((name) => name === base || name.startsWith(`${base}-`));
  }

  async insert(row: NewUserMemory): Promise<UserMemory> {
    this.beforeInsert?.(row);
    if (this.foreignKeys && !this.users.has(row.userId)) {
      throw Object.assign(new Error('violates foreign key constraint user_memories_user_id'), {
        code: '23503',
      });
    }
    if (
      this.rows.some((existing) => existing.userId === row.userId && existing.name === row.name)
    ) {
      throw new Error(`duplicate key user_memories_user_name_uidx (${row.userId}, ${row.name})`);
    }
    if (
      row.legacyMemgraphId &&
      this.rows.some((existing) => existing.legacyMemgraphId === row.legacyMemgraphId)
    ) {
      throw new Error('duplicate key user_memories_legacy_memgraph_id_uidx');
    }
    const now = new Date();
    const inserted: UserMemory = {
      id: row.id ?? `mem_${this.nextId++}`,
      userId: row.userId,
      organizationId: row.organizationId ?? null,
      name: row.name,
      title: row.title,
      description: row.description,
      type: row.type,
      body: row.body,
      source: row.source,
      confidence: row.confidence ?? 1,
      contentFingerprint: row.contentFingerprint,
      conversationId: row.conversationId ?? null,
      legacyMemgraphId: row.legacyMemgraphId ?? null,
      expiresAt: row.expiresAt ?? null,
      lastReferencedAt: row.lastReferencedAt ?? now,
      createdAt: row.createdAt ?? now,
      updatedAt: row.updatedAt ?? now,
    };
    this.rows.push(inserted);
    if (row.embedding) this.embeddings.set(inserted.id, row.embedding);
    return inserted;
  }

  async update(userId: string, id: string, patch: Partial<NewUserMemory>): Promise<void> {
    const row = this.rows.find((candidate) => candidate.userId === userId && candidate.id === id);
    if (!row) return;
    const { embedding, ...rest } = patch;
    Object.assign(row, rest, { updatedAt: new Date() });
    if (embedding) this.embeddings.set(id, embedding);
    else if (embedding === null) this.embeddings.delete(id);
  }

  async countMissingEmbeddings(): Promise<number> {
    return this.rows.filter((row) => !this.embeddings.has(row.id)).length;
  }

  async listMissingEmbeddings(
    afterId: string | null,
    limit: number,
  ): Promise<MemoryMissingEmbedding[]> {
    return this.rows
      .filter((row) => !this.embeddings.has(row.id) && (afterId === null || row.id > afterId))
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
      .slice(0, limit)
      .map(({ id, title, description, body }) => ({ id, title, description, body }));
  }

  async setEmbedding(memory: MemoryMissingEmbedding, embedding: number[]): Promise<boolean> {
    const row = this.rows.find((candidate) => candidate.id === memory.id);
    if (!row || this.embeddings.has(row.id)) return false;
    if (
      row.title !== memory.title ||
      row.description !== memory.description ||
      row.body !== memory.body
    ) {
      return false;
    }
    this.embeddings.set(row.id, embedding);
    return true;
  }

  async enforceCap(userId: string, cap: number, now: Date): Promise<CapResult> {
    const expired = this.remove(
      (row) => row.userId === userId && row.expiresAt !== null && row.expiresAt <= now,
      'expired',
    );
    const keep = new Set(
      this.rows
        .filter((row) => row.userId === userId)
        .sort(
          (a, b) =>
            b.lastReferencedAt.getTime() - a.lastReferencedAt.getTime() ||
            b.updatedAt.getTime() - a.updatedAt.getTime() ||
            b.id.localeCompare(a.id),
        )
        .slice(0, cap)
        .map((row) => row.id),
    );
    const evicted = this.remove((row) => row.userId === userId && !keep.has(row.id), 'evicted');
    return { expired, evicted };
  }

  async listCandidates(
    userId: string,
    org: MemoryOrgScope,
    keywordQuery: string | null,
    now: Date,
  ): Promise<UserMemoryCandidate[]> {
    const terms = keywordQuery ? keywordQuery.split(' or ') : [];
    return this.active(userId, now)
      .filter((row) => visible(row, org))
      .sort((a, b) => b.lastReferencedAt.getTime() - a.lastReferencedAt.getTime())
      .map((row) => {
        const words = new Set(
          normalizeMemoryText(`${row.title} ${row.description} ${row.body}`).split(' '),
        );
        const hits = terms.filter((term) => words.has(term)).length;
        return {
          id: row.id,
          name: row.name,
          description: row.description,
          type: row.type,
          confidence: row.confidence,
          lastReferencedAt: row.lastReferencedAt,
          keywordRank: terms.length > 0 ? hits / 10 : 0,
        };
      });
  }

  async getByIds(userId: string, ids: string[]): Promise<UserMemory[]> {
    return this.rows.filter((row) => row.userId === userId && ids.includes(row.id));
  }

  async touch(userId: string, ids: string[], at: Date): Promise<void> {
    for (const row of this.rows) {
      if (row.userId === userId && ids.includes(row.id)) row.lastReferencedAt = at;
    }
  }

  async deleteByConversation(userId: string, conversationId: string): Promise<number> {
    return this.remove(
      (row) => row.userId === userId && row.conversationId === conversationId,
      'forgotten',
    );
  }

  async deleteByName(userId: string, org: MemoryOrgScope, name: string): Promise<boolean> {
    return (
      this.remove(
        (row) => row.userId === userId && visible(row, org) && row.name === name,
        'deleted',
      ) > 0
    );
  }

  async existingUserIds(userIds: string[]): Promise<Set<string>> {
    return new Set(userIds.filter((id) => this.users.has(id)));
  }

  async legacyIdsPresent(legacyIds: string[]): Promise<Set<string>> {
    return new Set(
      this.rows
        .map((row) => row.legacyMemgraphId)
        .filter((id): id is string => id !== null && legacyIds.includes(id)),
    );
  }

  async tombstonedLegacyIds(legacyIds: string[]): Promise<Set<string>> {
    return new Set(legacyIds.filter((id) => this.tombstones.has(id)));
  }

  async insertLegacy(row: NewUserMemory & { legacyMemgraphId: string }): Promise<boolean> {
    if (this.rows.some((existing) => existing.legacyMemgraphId === row.legacyMemgraphId)) {
      return false;
    }
    await this.insert(row);
    return true;
  }

  async countActiveByUser(userIds: string[], now: Date): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const userId of userIds) {
      const total = this.active(userId, now).length;
      if (total > 0) counts.set(userId, total);
    }
    return counts;
  }

  async listUntouchedLegacy(now: Date): Promise<ActiveLegacyMemory[]> {
    return this.rows
      .filter((row) => untouchedLegacy(row) && (!row.expiresAt || row.expiresAt > now))
      .map((row) => ({ userId: row.userId, legacyMemgraphId: row.legacyMemgraphId as string }));
  }

  async deleteUntouchedLegacy(
    userId: string,
    legacyIds: string[],
    reason: UserMemoryTombstoneReason,
  ): Promise<string[]> {
    return this.removeRows(
      (row) =>
        row.userId === userId &&
        untouchedLegacy(row) &&
        legacyIds.includes(row.legacyMemgraphId as string),
      reason,
    ).map((row) => row.legacyMemgraphId as string);
  }

  forUser(userId: string): UserMemory[] {
    return this.rows.filter((row) => row.userId === userId);
  }

  /** Deletes a user the way the `user` FK cascade does. */
  deleteUser(userId: string): void {
    this.users.delete(userId);
    this.rows = this.rows.filter((row) => row.userId !== userId);
    for (const [id, tombstone] of this.tombstones) {
      if (tombstone.userId === userId) this.tombstones.delete(id);
    }
  }

  private remove(match: (row: UserMemory) => boolean, reason: UserMemoryTombstoneReason): number {
    return this.removeRows(match, reason).length;
  }

  private removeRows(
    match: (row: UserMemory) => boolean,
    reason: UserMemoryTombstoneReason,
  ): UserMemory[] {
    const removed = this.rows.filter(match);
    this.rows = this.rows.filter((row) => !match(row));
    removed.forEach((row) => this.embeddings.delete(row.id));
    for (const row of removed) {
      if (row.legacyMemgraphId && !this.tombstones.has(row.legacyMemgraphId)) {
        this.tombstones.set(row.legacyMemgraphId, { userId: row.userId, reason });
      }
    }
    return removed;
  }

  private active(userId: string, now: Date): UserMemory[] {
    return this.rows.filter(
      (row) => row.userId === userId && (!row.expiresAt || row.expiresAt > now),
    );
  }
}

function visible(row: UserMemory, org: MemoryOrgScope): boolean {
  return org === null || row.organizationId === null || row.organizationId === org;
}
