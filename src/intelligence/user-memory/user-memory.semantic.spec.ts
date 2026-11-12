import type { AgentMemory } from '@/intelligence/context-graph/interfaces/agent-memory.interface';
import {
  BASE_VECTOR,
  FakeMemoryEmbedder,
  vectorAt,
} from '../../../test/mocks/memory-embedder.fake';
import { FakeUserMemoryStore } from '../../../test/mocks/user-memory-store.fake';
import {
  MEMORY_MERGE_SIMILARITY,
  MEMORY_SEARCH_MAX_LIMIT,
  QUERY_EMBEDDING_BUDGET_MS,
  UserMemoryService,
} from './user-memory.service';

const NOW_ISO = '2026-10-29T12:00:00.000Z';
const BASE = BASE_VECTOR;

function extracted(content: string, overrides: Partial<AgentMemory> = {}): AgentMemory {
  return {
    id: `extracted_${content.length}`,
    userId: 'user_1',
    organizationId: 'org_1',
    type: 'preference',
    content,
    source: 'conversation',
    confidence: 0.6,
    createdAt: NOW_ISO,
    lastReferencedAt: NOW_ISO,
    ...overrides,
  };
}

function setup(vectors: Array<[string, number[]]> = []) {
  const store = new FakeUserMemoryStore(['user_1', 'user_2']);
  const embedder = new FakeMemoryEmbedder(vectors);
  const service = new UserMemoryService(store, embedder);
  return { store, embedder, service };
}

function store(service: UserMemoryService, memories: AgentMemory[], conversationId = 'chat_1') {
  return service.storeAgentMemories({
    userId: memories[0]?.userId ?? 'user_1',
    organizationId: memories[0]?.organizationId ?? 'org_1',
    conversationId,
    memories,
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('UserMemoryService: merging memories that mean the same', () => {
  const above = vectorAt(MEMORY_MERGE_SIMILARITY + 0.05);
  const below = vectorAt(MEMORY_MERGE_SIMILARITY - 0.05);

  it('stores the embedding of a new memory', async () => {
    const { store: rows, embedder, service } = setup([['short answers', BASE]]);

    await store(service, [extracted('Prefers short answers.')]);

    expect(embedder.calls).toHaveLength(1);
    expect(rows.embeddings.get(rows.rows[0].id)).toEqual(BASE);
  });

  it('refreshes the existing memory when a reworded copy of the same type comes in', async () => {
    const { store: rows, service } = setup([
      ['short answers', BASE],
      ['concise replies', above],
    ]);
    await store(service, [extracted('Prefers short answers.')], 'chat_1');

    await store(
      service,
      [extracted('Likes concise replies over long ones.', { confidence: 0.9 })],
      'chat_2',
    );

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({
        name: 'prefers-short-answers',
        body: 'Prefers short answers.',
        confidence: 0.9,
        conversationId: 'chat_1',
      }),
    ]);
  });

  it('keeps a memory merged by meaning tied to its own chat, so forgetting the newer one keeps it', async () => {
    const { store: rows, service } = setup([
      ['short answers', BASE],
      ['concise replies', above],
    ]);
    await store(service, [extracted('Prefers short answers.')], 'chat_1');
    await store(service, [extracted('Likes concise replies over long ones.')], 'chat_2');

    await service.forgetConversation('user_1', 'chat_2');

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({ name: 'prefers-short-answers', conversationId: 'chat_1' }),
    ]);
  });

  it('still re-ties an exact copy to the newer chat', async () => {
    const { store: rows, service } = setup([['short answers', BASE]]);
    await store(service, [extracted('Prefers short answers.')], 'chat_1');

    await store(service, [extracted('prefers SHORT answers')], 'chat_2');

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({ name: 'prefers-short-answers', conversationId: 'chat_2' }),
    ]);
  });

  it('merges a reworded copy within the same batch', async () => {
    const { store: rows, service } = setup([
      ['short answers', BASE],
      ['concise replies', above],
    ]);

    const stored = await store(service, [
      extracted('Prefers short answers.'),
      extracted('Likes concise replies over long ones.'),
    ]);

    expect(stored).toBe(2);
    expect(rows.forUser('user_1').map((row) => row.name)).toEqual(['prefers-short-answers']);
  });

  it('adds a new memory when the meaning is below the threshold', async () => {
    const { store: rows, service } = setup([
      ['short answers', BASE],
      ['detailed answers', below],
    ]);
    await store(service, [extracted('Prefers short answers.')]);

    await store(service, [extracted('Prefers detailed answers with examples.')]);

    expect(rows.forUser('user_1').map((row) => row.name)).toEqual([
      'prefers-short-answers',
      'prefers-detailed-answers-with-examples',
    ]);
  });

  it('never merges memories of different types', async () => {
    const { store: rows, service } = setup([
      ['ship mobile first', BASE],
      ['mobile first launch', above],
    ]);
    await store(service, [extracted('Decided to ship mobile first.', { type: 'decision' })]);

    await store(service, [extracted('Thinks a mobile first launch is best.', { type: 'context' })]);

    expect(rows.forUser('user_1').map((row) => row.type)).toEqual(['decision', 'context']);
  });

  it('never merges into a memory of another organization', async () => {
    const { store: rows, service } = setup([
      ['short answers', BASE],
      ['concise replies', above],
    ]);
    await store(service, [extracted('Prefers short answers.', { organizationId: 'org_2' })]);

    await store(service, [extracted('Likes concise replies over long ones.')]);

    expect(rows.forUser('user_1').map((row) => row.organizationId)).toEqual(['org_2', 'org_1']);
  });

  it('keeps what the user said explicitly when an extraction rewords it', async () => {
    const { store: rows, service } = setup([
      ['tea, never coffee', BASE],
      ['has tea instead', above],
    ]);
    await service.write('user_1', 'org_1', {
      name: 'tea-not-coffee',
      title: 'Tea, not coffee',
      description: 'Drinks tea, never coffee',
      type: 'preference',
      body: 'Drinks tea, never coffee.',
    });

    await store(service, [
      extracted("Doesn't drink coffee; always has tea instead.", { confidence: 0.4 }),
    ]);

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({
        name: 'tea-not-coffee',
        body: 'Drinks tea, never coffee.',
        source: 'user_explicit',
        confidence: 1,
        conversationId: null,
      }),
    ]);
  });

  it('stores exactly as before, without an embedding, when embedding fails', async () => {
    const {
      store: rows,
      embedder,
      service,
    } = setup([
      ['short answers', BASE],
      ['concise replies', above],
    ]);
    embedder.fail = true;

    await store(service, [extracted('Prefers short answers.')]);
    await store(service, [extracted('Likes concise replies over long ones.')]);

    expect(rows.forUser('user_1')).toHaveLength(2);
    expect(rows.embeddings.size).toBe(0);
  });

  it('stores without an embedding when embedding is unavailable', async () => {
    const { store: rows, embedder, service } = setup([['short answers', BASE]]);
    embedder.available = false;

    await store(service, [extracted('Prefers short answers.')]);

    expect(embedder.calls).toHaveLength(0);
    expect(rows.forUser('user_1')).toHaveLength(1);
    expect(rows.embeddings.size).toBe(0);
  });

  it('an explicit write that only means the same adds a new memory, with its embedding', async () => {
    const { store: rows, service } = setup([
      ['short answers', BASE],
      ['concise replies', above],
    ]);
    await store(service, [extracted('Prefers short answers.')]);

    const { created, entry } = await service.write('user_1', 'org_1', {
      title: 'Concise replies',
      description: 'Likes concise replies',
      type: 'preference',
      body: 'Likes concise replies over long ones.',
    });

    expect(created).toBe(true);
    expect(entry).toMatchObject({
      name: 'concise-replies',
      body: 'Likes concise replies over long ones.',
      source: 'user_explicit',
    });
    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({ name: 'prefers-short-answers', body: 'Prefers short answers.' }),
      expect.objectContaining({ name: 'concise-replies' }),
    ]);
    expect(rows.embeddings.get(rows.rows[1].id)).toEqual(above);
  });

  it('clears a stale embedding when rewriting a memory fails to embed', async () => {
    const { store: rows, embedder, service } = setup([['short answers', BASE]]);
    await service.write('user_1', 'org_1', {
      name: 'answers',
      title: 'Answers',
      description: 'Prefers short answers',
      type: 'preference',
      body: 'Prefers short answers.',
    });
    expect(rows.embeddings.size).toBe(1);
    embedder.fail = true;

    await service.write('user_1', 'org_1', {
      name: 'answers',
      title: 'Answers',
      description: 'Prefers long answers',
      type: 'preference',
      body: 'Prefers long answers.',
    });

    expect(rows.embeddings.size).toBe(0);
  });
});

describe('UserMemoryService.getForInjection: ranking by meaning', () => {
  // Three memories none of which shares a word with the query. Without
  // embeddings, type, recency and confidence order them: the preference first.
  async function seeded() {
    const ctx = setup([
      ['how much can we spend', BASE],
      ['budget is 40k', vectorAt(0.7, 1)],
      ['prefers short answers', vectorAt(0.1, 2)],
      ['lives in lisbon', vectorAt(0.05, 3)],
    ]);
    await ctx.service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      memories: [
        extracted('Prefers short answers', { type: 'preference', confidence: 1 }),
        extracted('Lives in Lisbon', { type: 'fact', confidence: 0.9 }),
        extracted('The launch budget is 40k euros', { type: 'context', confidence: 0.4 }),
      ],
    });
    // The budget memory was last used long ago.
    const budget = ctx.store.rows.find((row) => row.body.includes('budget'))!;
    budget.lastReferencedAt = new Date('2025-01-01T00:00:00Z');
    return ctx;
  }

  const query = 'How much can we spend?';
  const keywordOrder = [
    'Prefers short answers',
    'Lives in Lisbon',
    'The launch budget is 40k euros',
  ];

  it('ranks a strong meaning match first, over type and recency', async () => {
    const { service } = await seeded();

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      query,
    });

    expect(memories.map((memory) => memory.content)).toEqual([
      'The launch budget is 40k euros',
      'Prefers short answers',
      'Lives in Lisbon',
    ]);
  });

  it('ranks exactly as by keywords when there is no query', async () => {
    const { service, embedder } = await seeded();
    embedder.calls = [];

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
    });

    expect(embedder.calls).toHaveLength(0);
    expect(memories.map((memory) => memory.content)).toEqual(keywordOrder);
  });

  it('ranks exactly as by keywords when embedding is unavailable', async () => {
    const { service, embedder } = await seeded();
    embedder.available = false;

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      query,
    });

    expect(memories.map((memory) => memory.content)).toEqual(keywordOrder);
  });

  it('ranks exactly as by keywords when embedding the query fails', async () => {
    const { service, embedder } = await seeded();
    embedder.fail = true;

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      query,
    });

    expect(memories.map((memory) => memory.content)).toEqual(keywordOrder);
  });

  it('ranks a memory without an embedding by keywords alone', async () => {
    const { service, store: rows } = await seeded();
    const budget = rows.rows.find((row) => row.body.includes('budget'))!;
    rows.embeddings.delete(budget.id);

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      query,
    });

    expect(memories.map((memory) => memory.content)).toEqual(keywordOrder);
  });

  it(`gives up on a slow query embedding after ${QUERY_EMBEDDING_BUDGET_MS} ms and ranks by keywords`, async () => {
    const { service, embedder, store: rows } = await seeded();
    embedder.delayMs = QUERY_EMBEDDING_BUDGET_MS + 300;

    const started = Date.now();
    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      query,
    });
    const elapsed = Date.now() - started;

    expect(elapsed).toBeGreaterThanOrEqual(QUERY_EMBEDDING_BUDGET_MS - 20);
    expect(elapsed).toBeLessThan(QUERY_EMBEDDING_BUDGET_MS + 200);
    expect(memories.map((memory) => memory.content)).toEqual(keywordOrder);
    // The late embedding doesn't go on to score memories once the read moved on.
    await sleep(400);
    expect(rows.similarityReads).toEqual([]);
  });

  it('keeps the index order and marks the returned memories as used', async () => {
    const { service, store: rows } = await seeded();
    const stale = new Date('2026-01-01T00:00:00Z');
    rows.rows.forEach((row) => (row.lastReferencedAt = stale));

    const { index } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      query,
    });

    expect(index.total).toBe(3);
    expect(rows.rows.every((row) => row.lastReferencedAt > stale)).toBe(true);
  });
});

describe('UserMemoryService.search', () => {
  async function seeded() {
    const ctx = setup([
      ['how much can we spend', BASE],
      ['budget is 40k', vectorAt(0.7, 1)],
      ['marketing budget', vectorAt(0.5, 2)],
      ['lives in lisbon', vectorAt(0.05, 3)],
      ['org two budget', vectorAt(0.9, 4)],
      ['user two budget', vectorAt(0.95, 5)],
    ]);
    await ctx.service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_1',
      memories: [
        extracted('The launch budget is 40k euros', { type: 'context' }),
        extracted('The marketing budget is 15k euros', { type: 'fact' }),
        extracted('Lives in Lisbon', { type: 'fact' }),
      ],
    });
    await ctx.service.storeAgentMemories({
      userId: 'user_1',
      organizationId: 'org_2',
      memories: [extracted('Org two budget is secret', { organizationId: 'org_2' })],
    });
    await ctx.service.storeAgentMemories({
      userId: 'user_2',
      organizationId: 'org_1',
      memories: [extracted('User two budget is secret', { userId: 'user_2' })],
    });
    return ctx;
  }

  it('returns the user’s memories of this org by meaning, closest first', async () => {
    const { service } = await seeded();

    const result = await service.search({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'How much can we spend?',
    });

    expect(result.mode).toBe('semantic');
    expect(result.results).toEqual([
      {
        name: 'the-launch-budget-is-40k-euros',
        description: 'The launch budget is 40k euros',
        type: 'context',
        score: expect.closeTo(0.7, 5),
      },
      {
        name: 'the-marketing-budget-is-15k-euros',
        description: 'The marketing budget is 15k euros',
        type: 'fact',
        score: expect.closeTo(0.5, 5),
      },
    ]);
  });

  it(`honours the limit and caps it at ${MEMORY_SEARCH_MAX_LIMIT}`, async () => {
    const { service, store: rows } = setup([['query', BASE]]);
    for (let i = 0; i < 30; i += 1) {
      await rows.insert({
        userId: 'user_1',
        name: `memory-${i}`,
        title: `Memory ${i}`,
        description: `Memory ${i}`,
        type: 'fact',
        body: `Memory ${i}`,
        source: 'conversation',
        contentFingerprint: `fp-${i}`,
        embedding: vectorAt(0.9),
      });
    }

    const one = await service.search({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'query',
      limit: 1,
    });
    const many = await service.search({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'query',
      limit: 500,
    });

    expect(one.results).toHaveLength(1);
    expect(many.results).toHaveLength(MEMORY_SEARCH_MAX_LIMIT);
  });

  it('does not mark memories as used', async () => {
    const { service, store: rows } = await seeded();
    const stale = new Date('2026-01-01T00:00:00Z');
    rows.rows.forEach((row) => (row.lastReferencedAt = stale));

    await service.search({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'How much can we spend?',
    });

    expect(rows.rows.every((row) => row.lastReferencedAt.getTime() === stale.getTime())).toBe(true);
  });

  it('falls back to keyword search when embedding is unavailable', async () => {
    const { service, embedder } = await seeded();
    embedder.available = false;

    const result = await service.search({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'budget',
    });

    expect(result.mode).toBe('keyword');
    expect(result.results.map((row) => row.name).sort()).toEqual([
      'the-launch-budget-is-40k-euros',
      'the-marketing-budget-is-15k-euros',
    ]);
  });

  it('falls back to keyword search when no memory has an embedding yet', async () => {
    const { service, store: rows } = await seeded();
    rows.embeddings.clear();

    const result = await service.search({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'lisbon',
    });

    expect(result).toEqual({
      mode: 'keyword',
      results: [expect.objectContaining({ name: 'lives-in-lisbon' })],
    });
  });
});
