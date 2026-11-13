import { Inject, Injectable, Logger } from '@nestjs/common';
import { z } from 'zod';
import {
  USER_MEMORY_SOURCES,
  USER_MEMORY_TYPES,
  type NewUserMemory,
  type UserMemory,
  type UserMemorySource,
  type UserMemoryType,
} from '@/database/schema';
import type {
  AgentMemory,
  AgentMemoryStoreRequest,
} from '@/intelligence/context-graph/interfaces/agent-memory.interface';
import { EmbeddingService } from '@/intelligence/context-graph/services/embedding.service';
import { backfillMemoryEmbeddings } from './memory-embedding-backfill';
import {
  SemanticRankingStats,
  safeErrorSummary,
  withinBudget,
  type SemanticRankingOutcome,
} from './user-memory.embedding';
import { SEMANTIC_SIMILARITY_FLOOR, buildMemoryIndex, rankMemories } from './user-memory.ranking';
import {
  UserMemoryRepository,
  type MemoryEmbeddingBackfillTarget,
  type MemoryOrgScope,
  type UserMemoryStore,
} from './user-memory.repository';
import {
  MEMORY_DESCRIPTION_MAX_LENGTH,
  MEMORY_EMBEDDING_TEXT_MAX_CHARS,
  MEMORY_NAME_MAX_LENGTH,
  MEMORY_NAME_PATTERN,
  MEMORY_TITLE_MAX_LENGTH,
  buildKeywordQuery,
  byteLength,
  deriveMemoryDescription,
  deriveMemoryName,
  deriveMemoryTitle,
  memoryEmbeddingText,
  memoryFingerprint,
  singleLine,
} from './user-memory.text';
import type {
  MemoryEmbedder,
  MemoryReadPurpose,
  MemorySearchResponse,
  MemorySearchResult,
  UserMemoryEntry,
  UserMemoryIndex,
  UserMemoryWriteInput,
} from './user-memory.types';

/** Active memories kept per user; past it the least recently used are evicted. */
export const USER_MEMORY_CAP = 500;
/** Largest memory body an agent may write. */
export const MEMORY_BODY_MAX_BYTES = 16 * 1024;
/** Memories returned with each injection, best first. */
export const INJECTED_MEMORY_LIMIT = 20;
/** Longer bodies are cut in injections; agents read the full text with memory.read. */
const INJECTED_CONTENT_MAX_CHARS = 2_000;
const NAME_SUFFIX_ATTEMPTS = 99;

/**
 * Cosine similarity at or above which a new memory is the same as an existing
 * one of the same type, so it refreshes that one instead of adding a copy.
 * Measured with text-embedding-3-large (1536 dims) on title + description +
 * body. Reworded copies: "Prefers short, direct answers without long
 * explanations." / "Likes concise replies and doesn't want lengthy
 * explanations." 0.84; "Works at Acme as a staff engineer on the platform
 * team." / "Is a staff engineer at Acme, on the platform team." 0.93; morning
 * meetings, reworded, 0.85; weekly Friday status report, reworded, 0.87; "Drinks
 * tea, never coffee." / "Doesn't drink coffee; always has tea instead." 0.79;
 * "Decided to ship the mobile app before the web app." / "The team chose to
 * launch mobile first, then web." 0.71. Different but related facts: staff
 * engineer on platform / product manager on growth, both at Acme, 0.76; launch
 * budget 40k / marketing budget 15k 0.68; meetings before noon / meetings of
 * 30 minutes or less 0.66; lives in Lisbon / lives in Berlin 0.65; short
 * answers / detailed answers 0.58. The two ranges overlap, so the threshold
 * sits above the highest different pair: merging two different facts loses
 * one, while a missed copy only costs a slot.
 */
export const MEMORY_MERGE_SIMILARITY = 0.8;
/**
 * Longest a chat read waits to embed its query and score memories by meaning;
 * past it the request is aborted and the ranking is by keywords alone, as
 * before embeddings, so a read is never more than this slower. Ten uncached
 * query embeddings through OpenRouter (text-embedding-3-large, 1536 dims)
 * took p50 429 ms and p90 1140 ms (394-1188 ms; the slowest include a cold
 * connection), so 300 ms would have missed every one. 800 ms, the most chat
 * should wait, covers most warm calls; meeting-service runs this read in
 * parallel with routing, so it rarely adds the full budget.
 */
export const QUERY_EMBEDDING_BUDGET_MS = 800;
/**
 * Longest a save waits on embeddings before storing without one. Below
 * meeting-service's 5 s timeout on the store call, so the save lands before
 * the caller gives up; a write takes at most this plus its queries.
 */
export const STORE_EMBEDDING_TIMEOUT_MS = 2_000;
/** Longest a search waits to embed its query before falling back to keywords. */
export const SEARCH_EMBEDDING_TIMEOUT_MS = 2_000;
/**
 * Query embeddings (chat reads, searches) are new text almost every time and
 * about 25-30 KB of JSON each, so Redis keeps them an hour, for retries,
 * instead of the 30 days memory texts get.
 */
export const QUERY_EMBEDDING_CACHE_TTL_SECONDS = 60 * 60;
/** Most results one memory search returns. */
export const MEMORY_SEARCH_MAX_LIMIT = 20;
/** Texts per embedding request (EmbeddingService's batch limit). */
const EMBEDDING_BATCH_SIZE = 20;
/**
 * Most memories one embedMissing run reads: 100 requests of 20. The cron runs
 * every 15 minutes, so a backlog clears at up to 8,000 memories an hour (a
 * 20,000-memory backfill in about 2.5 hours); at roughly 300 tokens a memory
 * a full run is about 600k tokens of text-embedding-3-large.
 */
export const MISSING_EMBEDDINGS_MAX_ROWS = 2_000;
/**
 * Longest one embedMissing run spends embedding before it stops and leaves
 * the rest for the next. 100 batch requests take about 1-2 minutes; this
 * leaves the cron's other tasks most of its 15-minute interval.
 */
export const MISSING_EMBEDDINGS_TIME_BUDGET_MS = 5 * 60_000;

/** What one embedMissing run did, and how many memories still have no embedding. */
export interface MissingEmbeddingsRun {
  embedded: number;
  /** Rows that got an embedding or new text while the run was embedding them. */
  skipped: number;
  failed: number;
  remaining: number;
}

/** A usable vector: finite numbers, not all zero (cosine with a zero vector is NaN). */
function isUsableVector(vector: number[] | null | undefined): vector is number[] {
  return (
    !!vector &&
    vector.length > 0 &&
    vector.every(Number.isFinite) &&
    vector.some((value) => value !== 0)
  );
}

export const userMemoryNameSchema = z
  .string()
  .trim()
  .min(1)
  .max(MEMORY_NAME_MAX_LENGTH)
  .regex(MEMORY_NAME_PATTERN, 'name must be a kebab-case slug, e.g. "prefers-morning-meetings"');

export const userMemoryWriteSchema = z.object({
  name: userMemoryNameSchema.optional(),
  title: z.string().trim().min(1).max(MEMORY_TITLE_MAX_LENGTH),
  description: z.string().trim().min(1).max(MEMORY_DESCRIPTION_MAX_LENGTH).transform(singleLine),
  type: z.enum(USER_MEMORY_TYPES),
  body: z
    .string()
    .trim()
    .min(1)
    .refine((body) => byteLength(body) <= MEMORY_BODY_MAX_BYTES, {
      message: `body must be at most ${MEMORY_BODY_MAX_BYTES} bytes`,
    }),
});

/**
 * `base`, or `base-2`, `base-3`… when the user already has a memory by that
 * name. Call inside `withUserLock` so the name is still free at insert.
 */
export async function uniqueMemoryName(
  store: Pick<UserMemoryStore, 'namesLike'>,
  userId: string,
  base: string,
  fingerprint: string,
): Promise<string> {
  const taken = new Set(await store.namesLike(userId, base));
  if (!taken.has(base)) return base;
  for (let suffix = 2; suffix <= NAME_SUFFIX_ATTEMPTS + 1; suffix += 1) {
    const candidate = `${base}-${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
  return `${base}-${fingerprint.slice(0, 8)}`;
}

export class UserMemoryTooLargeError extends Error {
  constructor() {
    super(`Memory body must be at most ${MEMORY_BODY_MAX_BYTES} bytes`);
  }
}

/** The user already has a memory by this name, learned in another organization. */
export class UserMemoryNameConflictError extends Error {
  constructor(readonly memoryName: string) {
    super(`A memory named ${memoryName} belongs to another organization; choose another name`);
  }
}

function visibleIn(row: UserMemory, org: MemoryOrgScope): boolean {
  return org === null || row.organizationId === null || row.organizationId === org;
}

function isMemoryType(value: string): value is UserMemoryType {
  return (USER_MEMORY_TYPES as readonly string[]).includes(value);
}

function isMemorySource(value: string): value is UserMemorySource {
  return (USER_MEMORY_SOURCES as readonly string[]).includes(value);
}

function parseDate(value: string | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function laterOf(a: Date, b: Date | null): Date {
  return b && b > a ? b : a;
}

function clampConfidence(value: number): number {
  return Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0.5;
}

/**
 * Flow's per-user memories in Postgres: one short markdown note each, named by
 * a kebab-case slug. Serves the internal memory endpoints and backs the MCP
 * memory.* tools. Every method is scoped to one user. Reads, rewrites and
 * deletes made for an organization see only memories learned in that org or
 * in none (`organization_id IS NULL OR organization_id = :org`); the per-user
 * cap and forgetting a chat span all of the user's orgs.
 */
@Injectable()
export class UserMemoryService {
  private readonly logger = new Logger(UserMemoryService.name);
  private readonly rankingStats = new SemanticRankingStats(this.logger);

  private readonly embedder: MemoryEmbedder | null;

  /**
   * In the app, Nest must provide EmbeddingService (ContextGraphModule
   * exports it globally); a missing provider fails at startup rather than
   * silently turning embeddings off. Unit tests may pass none.
   */
  constructor(
    @Inject(UserMemoryRepository)
    private readonly store: UserMemoryStore & MemoryEmbeddingBackfillTarget,
    @Inject(EmbeddingService) embedder?: MemoryEmbedder | null,
  ) {
    this.embedder = embedder ?? null;
  }

  /**
   * Stores memories extracted from a chat. Near-identical content (same
   * normalized text), or content of the same type that means the same
   * (embeddings at least MEMORY_MERGE_SIMILARITY alike), updates the memory
   * the user already has instead of adding a copy (see mergeByMeaning for
   * how a match by meaning is merged). Without embeddings only exact copies
   * merge. An exact copy that has no embedding yet takes the one just made,
   * when its text is the text that was embedded. Returns how many memories
   * were stored or refreshed.
   */
  async storeAgentMemories(request: AgentMemoryStoreRequest): Promise<number> {
    if (request.memories.length === 0) return 0;
    const now = new Date();
    const bodies = request.memories.map((memory) => memory.content.trim());
    const texts = bodies.map((body) =>
      body
        ? memoryEmbeddingText({
            title: deriveMemoryTitle(body),
            description: deriveMemoryDescription(body),
            body,
          })
        : '',
    );
    // Embedded before taking the lock, so writes for the user never wait on it.
    const embeddings = await this.embedTexts(texts, { timeoutMs: STORE_EMBEDDING_TIMEOUT_MS });

    return this.store.withUserLock(request.userId, async (store) => {
      let stored = 0;
      for (const [i, memory] of request.memories.entries()) {
        const body = bodies[i];
        if (!body) continue;
        const fingerprint = memoryFingerprint(body);
        const embedding = embeddings[i];
        const copy = await store.findByFingerprint(
          request.userId,
          request.organizationId,
          fingerprint,
        );
        const similar =
          !copy && embedding
            ? await store.findSimilar(
                request.userId,
                request.organizationId,
                memory.type,
                embedding,
                MEMORY_MERGE_SIMILARITY,
                now,
              )
            : null;

        if (copy) {
          await store.update(
            request.userId,
            copy.id,
            this.mergeExtracted(copy, memory, request, now),
          );
          if (embedding && memoryEmbeddingText(copy) === texts[i]) {
            await store.setEmbedding(copy, embedding);
          }
        } else if (similar) {
          await store.update(
            request.userId,
            similar.id,
            this.mergeByMeaning(similar, memory, request, now, { body, fingerprint, embedding }),
          );
        } else {
          await store.insert({
            userId: request.userId,
            organizationId: request.organizationId,
            name: await uniqueMemoryName(
              store,
              request.userId,
              deriveMemoryName(body),
              fingerprint,
            ),
            title: deriveMemoryTitle(body),
            description: deriveMemoryDescription(body),
            type: memory.type,
            body,
            source: memory.source,
            confidence: clampConfidence(memory.confidence),
            contentFingerprint: fingerprint,
            conversationId: request.conversationId ?? null,
            expiresAt: parseDate(memory.expiresAt),
            lastReferencedAt: now,
            embedding,
          });
        }
        stored += 1;
      }

      const { evicted } = await store.enforceCap(request.userId, USER_MEMORY_CAP, now);
      if (evicted > 0) {
        this.logger.log(`Evicted ${evicted} memories for user ${request.userId} past the cap`);
      }
      return stored;
    });
  }

  /**
   * The user's memories for a prompt, best first, plus the compact index.
   * Ranking weighs a Postgres full-text match against `query`, how close in
   * meaning a memory is to `query` (when the query embeds within
   * QUERY_EMBEDDING_BUDGET_MS and the memory has an embedding), the memory
   * type, how recently it was used and its confidence. Only memories of
   * `organizationId` or of no org are considered. Each memory carries when it
   * was last used before this read; unless `purpose` is `background`, the
   * returned memories are then marked as used now.
   */
  async getForInjection(input: {
    userId: string;
    organizationId: string;
    query?: string;
    purpose?: MemoryReadPurpose;
  }): Promise<{ memories: AgentMemory[]; index: UserMemoryIndex }> {
    const now = new Date();
    // The query embeds while the candidates load, and is aborted after the
    // budget, so this read waits at most QUERY_EMBEDDING_BUDGET_MS longer.
    const [candidates, similarities] = await Promise.all([
      this.store.listCandidates(
        input.userId,
        input.organizationId,
        buildKeywordQuery(input.query),
        now,
      ),
      this.querySimilarities(input.userId, input.organizationId, input.query, now),
    ]);
    const index = buildMemoryIndex(
      candidates.map(({ name, description, type }) => ({ name, description, type })),
    );

    const rankable = similarities
      ? candidates.map((candidate) => ({
          ...candidate,
          semanticSimilarity: similarities.get(candidate.id) ?? null,
        }))
      : candidates;
    const top = rankMemories(rankable, now).slice(0, INJECTED_MEMORY_LIMIT);
    const ids = top.map((candidate) => candidate.id);
    const rows = new Map(
      (await this.store.getByIds(input.userId, ids)).map((row) => [row.id, row]),
    );

    // Built before the touch, so each memory carries its previous last use.
    const memories = ids.flatMap((id) => {
      const row = rows.get(id);
      return row ? [this.toAgentMemory(row, input.organizationId)] : [];
    });

    if (input.purpose !== 'background') {
      try {
        await this.store.touch(input.userId, ids, now);
      } catch (error) {
        this.logger.warn(`Failed to mark memories as used for user ${input.userId}`, error);
      }
    }
    return { memories, index };
  }

  /**
   * Searches all of the user's active memories (of `organizationId` or of no
   * org) by meaning: memories with an embedding at or above
   * SEMANTIC_SIMILARITY_FLOOR, closest first (`score` = cosine similarity),
   * then the keyword matches not among those (`score` = full-text rank), so
   * memories without an embedding, or whose words match but whose meaning
   * scored low, aren't hidden. Falls back to keyword search
   * over every memory when the query can't be embedded, no memory has an
   * embedding, or none is close enough. Searching doesn't count as using a
   * memory.
   */
  async search(input: {
    userId: string;
    organizationId: MemoryOrgScope;
    query: string;
    limit?: number;
  }): Promise<MemorySearchResponse> {
    const limit = Math.min(
      MEMORY_SEARCH_MAX_LIMIT,
      Math.max(1, Math.floor(input.limit ?? MEMORY_SEARCH_MAX_LIMIT)),
    );
    const query = input.query.trim();
    const keywordQuery = buildKeywordQuery(query);
    const now = new Date();

    const [embedding] = await this.embedTexts([query], {
      timeoutMs: SEARCH_EMBEDDING_TIMEOUT_MS,
      cacheTtlSeconds: QUERY_EMBEDDING_CACHE_TTL_SECONDS,
    });
    const [similarities, candidates] = await Promise.all([
      embedding
        ? this.store.listSimilarities(input.userId, input.organizationId, embedding, now)
        : Promise.resolve([]),
      keywordQuery
        ? this.store.listCandidates(input.userId, input.organizationId, keywordQuery, now)
        : Promise.resolve([]),
    ]);
    const keywordHits = (rows: typeof candidates): MemorySearchResult[] =>
      rows
        .filter((row) => row.keywordRank > 0)
        .sort((a, b) => b.keywordRank - a.keywordRank || a.name.localeCompare(b.name))
        .map(({ name, description, type, keywordRank }) => ({
          name,
          description,
          type,
          match: 'keyword' as const,
          score: keywordRank,
        }));

    const semantic: MemorySearchResult[] = similarities
      .filter((row) => Number.isFinite(row.similarity))
      .filter((row) => row.similarity >= SEMANTIC_SIMILARITY_FLOOR)
      .sort((a, b) => b.similarity - a.similarity || a.name.localeCompare(b.name))
      .map(({ name, description, type, similarity }) => ({
        name,
        description,
        type,
        match: 'semantic' as const,
        score: similarity,
      }));
    if (semantic.length === 0) {
      return { mode: 'keyword', results: keywordHits(candidates).slice(0, limit) };
    }

    // Keyword matches the semantic results don't already hold follow them:
    // memories without an embedding, and exact words in one that scored low.
    const found = new Set(semantic.map((result) => result.name));
    const more = keywordHits(candidates.filter((row) => !found.has(row.name)));
    return { mode: 'semantic', results: [...semantic, ...more].slice(0, limit) };
  }

  /** The compact index alone: `name (type): description` per active memory. */
  async getIndex(userId: string, organizationId: MemoryOrgScope): Promise<UserMemoryIndex> {
    const candidates = await this.store.listCandidates(userId, organizationId, null, new Date());
    return buildMemoryIndex(
      candidates.map(({ name, description, type }) => ({ name, description, type })),
    );
  }

  /** One memory by name, or null. Reading it counts as using it. */
  async read(
    userId: string,
    organizationId: MemoryOrgScope,
    name: string,
  ): Promise<UserMemoryEntry | null> {
    const row = await this.store.findByName(userId, organizationId, name);
    const now = new Date();
    if (!row || (row.expiresAt && row.expiresAt <= now)) return null;
    await this.store.touch(userId, [row.id], now);
    return this.toEntry({ ...row, lastReferencedAt: now });
  }

  /**
   * Creates or rewrites a memory an agent manages explicitly. With a name that
   * exists, rewrites it. Otherwise content near-identical to an existing
   * memory updates that one (renamed to `name` when given); anything else is
   * a new memory, named from `name` or the title. An explicit write unties
   * the memory from the chat it was learned in, so deleting that chat no
   * longer forgets it. Throws UserMemoryNameConflictError when `name` is
   * taken by a memory of another org.
   */
  async write(
    userId: string,
    organizationId: string | null,
    input: UserMemoryWriteInput,
  ): Promise<{ entry: UserMemoryEntry; created: boolean }> {
    const body = input.body.trim();
    if (byteLength(body) > MEMORY_BODY_MAX_BYTES) throw new UserMemoryTooLargeError();
    const fingerprint = memoryFingerprint(body);
    const now = new Date();
    const title = input.title.trim();
    const description = singleLine(input.description);
    const text = memoryEmbeddingText({ title, description, body });
    const [embedding] = await this.embedTexts([text], { timeoutMs: STORE_EMBEDDING_TIMEOUT_MS });
    // When embedding failed, a rewrite keeps the memory's embedding if its
    // text is unchanged, and clears it if the text changed (it would be stale).
    const embeddingFor = (existing: UserMemory) =>
      embedding || memoryEmbeddingText(existing) !== text ? { embedding } : {};

    return this.store.withUserLock(userId, async (store) => {
      const fields = {
        title,
        description,
        type: input.type,
        body,
        source: 'user_explicit' as const,
        confidence: 1,
        contentFingerprint: fingerprint,
        lastReferencedAt: now,
        expiresAt: null,
        conversationId: null,
      };

      let name = input.name;
      let created = false;
      // Names are unique per user across orgs, so look the name up unscoped.
      const named = name ? await store.findByName(userId, null, name) : null;
      if (named && !visibleIn(named, organizationId)) {
        throw new UserMemoryNameConflictError(named.name);
      }
      if (named) {
        await store.update(userId, named.id, { ...fields, ...embeddingFor(named) });
      } else {
        // Only exact copies: a memory the user asked to keep never overwrites
        // one that merely means something similar.
        const duplicate = await store.findByFingerprint(userId, organizationId, fingerprint);
        if (duplicate) {
          name = name ?? duplicate.name;
          await store.update(userId, duplicate.id, { ...fields, name, ...embeddingFor(duplicate) });
        } else {
          name =
            name ??
            (await uniqueMemoryName(store, userId, deriveMemoryName(fields.title), fingerprint));
          await store.insert({ ...fields, embedding, userId, organizationId, name });
          created = true;
        }
      }

      await store.enforceCap(userId, USER_MEMORY_CAP, now);
      const row = await store.findByName(userId, null, name as string);
      if (!row) throw new Error(`Memory ${name} was not saved`);
      return { entry: this.toEntry(row), created };
    });
  }

  async delete(userId: string, organizationId: MemoryOrgScope, name: string): Promise<boolean> {
    return this.store.deleteByName(userId, organizationId, name);
  }

  /** Forgets every memory extracted from one chat. Returns how many were deleted. */
  async forgetConversation(userId: string, conversationId: string): Promise<number> {
    return this.store.deleteByConversation(userId, conversationId);
  }

  /**
   * Embeds memories of every user that have no embedding (rows from before
   * the column, and saves whose embedding failed or timed out), reading at
   * most `maxRows` and stopping after `timeoutMs`; the cron runs it, so each
   * run picks up where the last left off. Only rows whose text is unchanged
   * since they were read are written. Null when embedding is unavailable, and
   * when the provider keeps failing (logged).
   */
  async embedMissing(
    limits: { maxRows: number; timeoutMs: number } = {
      maxRows: MISSING_EMBEDDINGS_MAX_ROWS,
      timeoutMs: MISSING_EMBEDDINGS_TIME_BUDGET_MS,
    },
  ): Promise<MissingEmbeddingsRun | null> {
    const embedder = this.embedder;
    if (!embedder?.isAvailable()) return null;
    try {
      const { embedded, skipped, failed } = await backfillMemoryEmbeddings({
        target: this.store,
        embedder,
        dryRun: false,
        maxRows: limits.maxRows,
        signal: AbortSignal.timeout(limits.timeoutMs),
        log: (line) => this.logger.debug(line),
      });
      return { embedded, skipped, failed, remaining: await this.store.countMissingEmbeddings() };
    } catch (error) {
      this.logger.warn(`Embedding memories without one stopped: ${safeErrorSummary(error)}`);
      return null;
    }
  }

  /**
   * Embeddings for `texts`, in order; null for an empty text, for a vector
   * that can't be compared (non-finite or all zero), and for every text when
   * embedding is unavailable, fails or takes longer than `timeoutMs` (the
   * request is then aborted). Never throws.
   */
  private async embedTexts(
    texts: string[],
    options: { timeoutMs: number; cacheTtlSeconds?: number },
  ): Promise<Array<number[] | null>> {
    const none = texts.map(() => null);
    const embedder = this.embedder;
    const wanted = texts.flatMap((text, i) => (text ? [i] : []));
    if (!embedder || wanted.length === 0 || !embedder.isAvailable()) return none;

    const vectors = await withinBudget(
      options.timeoutMs,
      async (signal) => {
        const out: number[][] = [];
        for (let start = 0; start < wanted.length; start += EMBEDDING_BATCH_SIZE) {
          const batch = wanted
            .slice(start, start + EMBEDDING_BATCH_SIZE)
            .map((i) => texts[i].slice(0, MEMORY_EMBEDDING_TEXT_MAX_CHARS));
          out.push(
            ...(await embedder.embedBatch(batch, {
              signal,
              ...(options.cacheTtlSeconds !== undefined
                ? { cacheTtlSeconds: options.cacheTtlSeconds }
                : {}),
            })),
          );
        }
        return out;
      },
      {
        onError: (error) => this.logger.warn(`Memory embedding failed: ${safeErrorSummary(error)}`),
        onTimeout: () =>
          this.logger.debug(`Memory embedding missed its ${options.timeoutMs} ms budget`),
      },
    );
    if (!vectors || vectors.length !== wanted.length) return none;
    const result: Array<number[] | null> = [...none];
    wanted.forEach((textIndex, i) => {
      const vector = vectors[i];
      result[textIndex] = isUsableVector(vector) ? vector : null;
    });
    return result;
  }

  /**
   * Similarity of each of the user's embedded memories to `query`, or null
   * when there is no query, embedding is unavailable, or embedding the query
   * and scoring the memories fails or misses QUERY_EMBEDDING_BUDGET_MS (the
   * provider request is then aborted, and never retried). Each outcome is
   * counted for the periodic summary.
   */
  private async querySimilarities(
    userId: string,
    organizationId: MemoryOrgScope,
    query: string | undefined,
    now: Date,
  ): Promise<Map<string, number> | null> {
    const text = query?.trim().slice(0, MEMORY_EMBEDDING_TEXT_MAX_CHARS);
    if (!text) return null;
    const embedder = this.embedder;
    if (!embedder?.isAvailable()) {
      this.rankingStats.record('unavailable');
      return null;
    }

    let outcome: SemanticRankingOutcome = 'failed';
    const similarities = await withinBudget(
      QUERY_EMBEDDING_BUDGET_MS,
      async (signal) => {
        const [embedding] = await embedder.embedBatch([text], {
          signal,
          maxRetries: 0,
          cacheTtlSeconds: QUERY_EMBEDDING_CACHE_TTL_SECONDS,
        });
        if (!isUsableVector(embedding) || signal.aborted) return null;
        const rows = await this.store.listSimilarities(userId, organizationId, embedding, now);
        return new Map(
          rows
            .filter((row) => Number.isFinite(row.similarity))
            .map((row) => [row.id, row.similarity]),
        );
      },
      {
        onError: (error) =>
          this.logger.warn(
            `Ranking memories by meaning failed for user ${userId}: ${safeErrorSummary(error)}`,
          ),
        onTimeout: () => {
          outcome = 'timeout';
          this.logger.debug(
            `Ranking memories by meaning missed its ${QUERY_EMBEDDING_BUDGET_MS} ms budget for user ${userId}`,
          );
        },
      },
    );
    if (similarities) outcome = 'ranked';
    this.rankingStats.record(outcome);
    return similarities;
  }

  /**
   * The update for an extracted memory that only means the same as one the
   * user has (found by embedding, not by exact text, and only in exactly the
   * request's org scope; see findSimilar). What the user said explicitly
   * outranks what was inferred; otherwise the newer text wins, so a
   * correction ("the budget is now 50k") replaces the stale value:
   * - a memory the user saved by hand (`memory.write`: `user_explicit` and
   *   tied to no chat) is never replaced by extraction, even explicit
   *   extraction: only when it was last used is refreshed;
   * - an explicit memory learned in a chat, met by inferred text: the same,
   *   only refreshed;
   * - otherwise the incoming text replaces body, title, description,
   *   fingerprint and embedding. Its confidence and expiry come with it, the
   *   source becomes `user_explicit` if the incoming one is (else stays), and
   *   the memory is tied to the newer chat its content now comes from.
   * The org and type always stay. So does the name, since the read tool and
   * the index address memories by it; it may now describe the older text.
   */
  private mergeByMeaning(
    existing: UserMemory,
    memory: AgentMemory,
    request: AgentMemoryStoreRequest,
    now: Date,
    incoming: { body: string; fingerprint: string; embedding: number[] | null },
  ): Partial<NewUserMemory> {
    const lastReferencedAt = laterOf(existing.lastReferencedAt, now);
    const incomingExplicit = memory.source === 'user_explicit';
    const existingExplicit = existing.source === 'user_explicit';
    const savedByHand = existingExplicit && existing.conversationId === null;
    if (savedByHand || (existingExplicit && !incomingExplicit)) {
      return { lastReferencedAt };
    }
    return {
      title: deriveMemoryTitle(incoming.body),
      description: deriveMemoryDescription(incoming.body),
      body: incoming.body,
      contentFingerprint: incoming.fingerprint,
      embedding: incoming.embedding,
      source: incomingExplicit ? 'user_explicit' : existing.source,
      confidence: clampConfidence(memory.confidence),
      expiresAt: parseDate(memory.expiresAt),
      conversationId: request.conversationId ?? null,
      lastReferencedAt,
    };
  }

  /** The update for an exact copy (same fingerprint) of a memory the user has. */
  private mergeExtracted(
    existing: UserMemory,
    memory: AgentMemory,
    request: AgentMemoryStoreRequest,
    now: Date,
  ): Partial<NewUserMemory> {
    const explicit = existing.source === 'user_explicit';
    const incomingExpiry = parseDate(memory.expiresAt);
    return {
      // What the user said explicitly outranks what was inferred later.
      type: explicit ? existing.type : memory.type,
      source: explicit ? existing.source : memory.source,
      confidence: Math.max(existing.confidence, clampConfidence(memory.confidence)),
      // No expiry on either side wins; otherwise keep the later one.
      expiresAt:
        existing.expiresAt && incomingExpiry ? laterOf(existing.expiresAt, incomingExpiry) : null,
      lastReferencedAt: laterOf(existing.lastReferencedAt, now),
      // Re-learned in a newer chat: forgetting that chat forgets it. A memory
      // that was never tied to a chat stays untied.
      conversationId:
        existing.conversationId === null
          ? null
          : (request.conversationId ?? existing.conversationId),
      organizationId: existing.organizationId ?? request.organizationId,
    };
  }

  /** The legacy AgentMemory shape meeting-service reads from /internal/context/memory. */
  private toAgentMemory(row: UserMemory, organizationId: string): AgentMemory {
    const content =
      row.body.length > INJECTED_CONTENT_MAX_CHARS
        ? `${row.body.slice(0, INJECTED_CONTENT_MAX_CHARS - 1)}…`
        : row.body;
    return {
      id: row.id,
      userId: row.userId,
      organizationId: row.organizationId ?? organizationId,
      // Types added after this contract read as plain context to old callers.
      type: isMemoryType(row.type) ? row.type : 'context',
      content,
      source: isMemorySource(row.source) ? row.source : 'conversation',
      confidence: row.confidence,
      ...(row.expiresAt ? { expiresAt: row.expiresAt.toISOString() } : {}),
      createdAt: row.createdAt.toISOString(),
      lastReferencedAt: row.lastReferencedAt.toISOString(),
    };
  }

  private toEntry(row: UserMemory): UserMemoryEntry {
    return {
      name: row.name,
      title: row.title,
      description: row.description,
      type: row.type,
      body: row.body,
      source: row.source,
      confidence: row.confidence,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      lastReferencedAt: row.lastReferencedAt.toISOString(),
      expiresAt: row.expiresAt?.toISOString() ?? null,
    };
  }
}
