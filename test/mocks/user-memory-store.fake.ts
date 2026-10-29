import type { NewUserMemory, UserMemory } from '@/database/schema';
import type {
  LegacyMemoryCopyTarget,
  UserMemoryCandidate,
  UserMemoryStore,
} from '@/intelligence/user-memory/user-memory.repository';
import { normalizeMemoryText } from '@/intelligence/user-memory/user-memory.text';

/**
 * In-memory UserMemoryStore for unit tests. Mirrors the Drizzle store's
 * contract: per-user scoping, unique (user, name) and legacy id, active =
 * not expired, candidates newest-used first. Keyword rank stands in for
 * Postgres `ts_rank`: the share of query terms found in the memory text.
 */
export class FakeUserMemoryStore implements UserMemoryStore, LegacyMemoryCopyTarget {
  rows: UserMemory[] = [];
  users = new Set<string>();
  lockedUsers: string[] = [];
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

  async findByFingerprint(userId: string, fingerprint: string): Promise<UserMemory | null> {
    return (
      this.rows
        .filter((row) => row.userId === userId && row.contentFingerprint === fingerprint)
        .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())[0] ?? null
    );
  }

  async findByName(userId: string, name: string): Promise<UserMemory | null> {
    return this.rows.find((row) => row.userId === userId && row.name === name) ?? null;
  }

  async namesLike(userId: string, base: string): Promise<string[]> {
    return this.rows
      .filter((row) => row.userId === userId)
      .map((row) => row.name)
      .filter((name) => name === base || name.startsWith(`${base}-`));
  }

  async insert(row: NewUserMemory): Promise<UserMemory> {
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
    return inserted;
  }

  async update(userId: string, id: string, patch: Partial<NewUserMemory>): Promise<void> {
    const row = this.rows.find((candidate) => candidate.userId === userId && candidate.id === id);
    if (row) Object.assign(row, patch, { updatedAt: new Date() });
  }

  async enforceCap(userId: string, cap: number, now: Date): Promise<number> {
    const before = this.rows.length;
    this.rows = this.rows.filter(
      (row) => row.userId !== userId || !row.expiresAt || row.expiresAt > now,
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
    this.rows = this.rows.filter((row) => row.userId !== userId || keep.has(row.id));
    return before - this.rows.length;
  }

  async listCandidates(
    userId: string,
    keywordQuery: string | null,
    now: Date,
  ): Promise<UserMemoryCandidate[]> {
    const terms = keywordQuery ? keywordQuery.split(' or ') : [];
    return this.active(userId, now)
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
    const before = this.rows.length;
    this.rows = this.rows.filter(
      (row) => row.userId !== userId || row.conversationId !== conversationId,
    );
    return before - this.rows.length;
  }

  async deleteByName(userId: string, name: string): Promise<boolean> {
    const before = this.rows.length;
    this.rows = this.rows.filter((row) => row.userId !== userId || row.name !== name);
    return this.rows.length < before;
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

  async insertLegacy(row: NewUserMemory & { legacyMemgraphId: string }): Promise<boolean> {
    if (this.rows.some((existing) => existing.legacyMemgraphId === row.legacyMemgraphId)) {
      return false;
    }
    await this.insert(row);
    return true;
  }

  async countActiveLegacyByUser(userIds: string[], now: Date): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const userId of userIds) {
      const total = this.active(userId, now).filter((row) => row.legacyMemgraphId).length;
      if (total > 0) counts.set(userId, total);
    }
    return counts;
  }

  forUser(userId: string): UserMemory[] {
    return this.rows.filter((row) => row.userId === userId);
  }

  private active(userId: string, now: Date): UserMemory[] {
    return this.rows.filter(
      (row) => row.userId === userId && (!row.expiresAt || row.expiresAt > now),
    );
  }
}
