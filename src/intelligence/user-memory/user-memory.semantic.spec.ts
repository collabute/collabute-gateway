import { Logger } from '@nestjs/common';
import type { AgentMemory } from '@/intelligence/context-graph/interfaces/agent-memory.interface';
import {
  BASE_VECTOR,
  FakeMemoryEmbedder,
  vectorAt,
} from '../../../test/mocks/memory-embedder.fake';
import { FakeUserMemoryStore } from '../../../test/mocks/user-memory-store.fake';
import { MEMORY_EMBEDDING_TEXT_MAX_CHARS, memoryFingerprint } from './user-memory.text';
import { SemanticRankingStats } from './user-memory.embedding';
import {
  MEMORY_MERGE_SIMILARITY,
  MEMORY_SEARCH_MAX_LIMIT,
  QUERY_EMBEDDING_BUDGET_MS,
  QUERY_EMBEDDING_CACHE_TTL_SECONDS,
  STORE_EMBEDDING_TIMEOUT_MS,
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

describe('UserMemoryService: merging memories that mean the same', () => {
  const above = vectorAt(MEMORY_MERGE_SIMILARITY + 0.05);
  const below = vectorAt(MEMORY_MERGE_SIMILARITY - 0.05);

  it('stores the embedding of a new memory', async () => {
    const { store: rows, embedder, service } = setup([['short answers', BASE]]);

    await store(service, [extracted('Prefers short answers.')]);

    expect(embedder.calls).toHaveLength(1);
    expect(rows.embeddings.get(rows.rows[0].id)).toEqual(BASE);
  });

  it('replaces an inferred memory with the newer reworded text, keeping its name', async () => {
    const { store: rows, service } = setup([
      ['short answers', BASE],
      ['concise replies', above],
    ]);
    await store(service, [extracted('Prefers short answers.', { confidence: 0.9 })], 'chat_1');

    await store(
      service,
      [extracted('Likes concise replies over long ones.', { confidence: 0.6 })],
      'chat_2',
    );

    const [row] = rows.forUser('user_1');
    expect(rows.forUser('user_1')).toHaveLength(1);
    expect(row).toMatchObject({
      name: 'prefers-short-answers',
      title: 'Likes concise replies over long ones',
      description: 'Likes concise replies over long ones.',
      body: 'Likes concise replies over long ones.',
      contentFingerprint: memoryFingerprint('Likes concise replies over long ones.'),
      confidence: 0.6,
      conversationId: 'chat_2',
    });
    expect(rows.embeddings.get(row.id)).toEqual(above);
  });

  it('a correction replaces the stale value instead of raising its confidence', async () => {
    const { store: rows, service } = setup([
      ['budget is 40k', BASE],
      ['budget is now 50k', above],
    ]);
    await store(service, [
      extracted('The launch budget is 40k euros.', { type: 'fact', confidence: 0.7 }),
    ]);

    await store(service, [
      extracted('The launch budget is now 50k euros.', { type: 'fact', confidence: 0.9 }),
    ]);

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({
        name: 'the-launch-budget-is-40k-euros',
        body: 'The launch budget is now 50k euros.',
        confidence: 0.9,
      }),
    ]);
  });

  it('an explicit memory said in chat replaces an inferred one and becomes explicit', async () => {
    const { store: rows, service } = setup([
      ['budget is 40k', BASE],
      ['budget is now 50k', above],
    ]);
    await store(
      service,
      [extracted('The launch budget is 40k euros.', { type: 'fact' })],
      'chat_1',
    );

    await store(
      service,
      [extracted('The launch budget is now 50k euros.', { type: 'fact', source: 'user_explicit' })],
      'chat_2',
    );

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({
        name: 'the-launch-budget-is-40k-euros',
        body: 'The launch budget is now 50k euros.',
        source: 'user_explicit',
        conversationId: 'chat_2',
      }),
    ]);
  });

  it('an inferred memory never replaces an explicit one said in chat; only its last use moves', async () => {
    const { store: rows, service } = setup([
      ['budget is 40k', BASE],
      ['budget is now 50k', above],
    ]);
    const expiresAt = '2030-01-01T00:00:00.000Z';
    await store(
      service,
      [
        extracted('The launch budget is 40k euros.', {
          type: 'fact',
          source: 'user_explicit',
          confidence: 0.8,
          expiresAt,
        }),
      ],
      'chat_1',
    );
    const [before] = rows.forUser('user_1').map((row) => ({ ...row }));
    rows.rows[0].lastReferencedAt = new Date('2026-01-01T00:00:00Z');

    await store(
      service,
      [extracted('The launch budget is now 50k euros.', { type: 'fact', confidence: 1 })],
      'chat_2',
    );

    const [after] = rows.forUser('user_1');
    expect(rows.forUser('user_1')).toHaveLength(1);
    expect(after).toMatchObject({
      body: before.body,
      title: before.title,
      contentFingerprint: before.contentFingerprint,
      source: 'user_explicit',
      confidence: 0.8,
      expiresAt: new Date(expiresAt),
      conversationId: 'chat_1',
    });
    expect(after.lastReferencedAt.getTime()).toBeGreaterThan(
      new Date('2026-01-01T00:00:00Z').getTime(),
    );
    expect(rows.embeddings.get(after.id)).toEqual(BASE);
  });

  describe('org scope', () => {
    const noOrgShortAnswers = {
      userId: 'user_1',
      organizationId: null,
      name: 'prefers-short-answers',
      title: 'Prefers short answers',
      description: 'Prefers short answers.',
      type: 'preference',
      body: 'Prefers short answers.',
      source: 'conversation',
      contentFingerprint: memoryFingerprint('Prefers short answers.'),
      embedding: BASE,
    };

    it('merges by meaning within the same org', async () => {
      const { store: rows, service } = setup([
        ['short answers', BASE],
        ['concise replies', above],
      ]);
      await store(service, [extracted('Prefers short answers.')]);

      await store(service, [extracted('Likes concise replies over long ones.')]);

      expect(rows.forUser('user_1')).toEqual([
        expect.objectContaining({
          organizationId: 'org_1',
          body: 'Likes concise replies over long ones.',
        }),
      ]);
    });

    it('never puts an org’s text into a memory with no org: it adds an org memory instead', async () => {
      const { store: rows, service } = setup([
        ['short answers', BASE],
        ['concise replies', above],
      ]);
      // A copy: the fake hands back the stored row itself.
      const noOrg = { ...(await rows.insert(noOrgShortAnswers)) };

      await store(service, [extracted('Likes concise replies over long ones.')]);

      expect(rows.forUser('user_1')).toEqual([
        expect.objectContaining({
          id: noOrg.id,
          organizationId: null,
          body: 'Prefers short answers.',
          updatedAt: noOrg.updatedAt,
        }),
        expect.objectContaining({
          organizationId: 'org_1',
          body: 'Likes concise replies over long ones.',
        }),
      ]);
      expect(rows.embeddings.get(noOrg.id)).toEqual(BASE);
    });

    it('never merges a request with no org into an org’s memory', async () => {
      const { store: rows, service } = setup([
        ['short answers', BASE],
        ['concise replies', above],
      ]);
      await store(service, [extracted('Prefers short answers.')]);

      // Extraction always sends an org today; the store must hold either way.
      await service.storeAgentMemories({
        userId: 'user_1',
        organizationId: null as unknown as string,
        conversationId: 'chat_2',
        memories: [extracted('Likes concise replies over long ones.')],
      });

      expect(rows.forUser('user_1')).toEqual([
        expect.objectContaining({ organizationId: 'org_1', body: 'Prefers short answers.' }),
        expect.objectContaining({
          organizationId: null,
          body: 'Likes concise replies over long ones.',
        }),
      ]);
    });
  });

  it('never replaces a memory the user saved by hand, even with explicit text from a chat', async () => {
    const { store: rows, service } = setup([
      ['budget is 40k', BASE],
      ['budget is now 50k', above],
    ]);
    await service.write('user_1', 'org_1', {
      name: 'launch-budget',
      title: 'Launch budget',
      description: 'The launch budget is 40k euros',
      type: 'fact',
      body: 'The launch budget is 40k euros.',
    });
    const [saved] = rows.forUser('user_1').map((row) => ({ ...row }));
    rows.rows[0].lastReferencedAt = new Date('2026-01-01T00:00:00Z');

    await store(
      service,
      [extracted('The launch budget is now 50k euros.', { type: 'fact', source: 'user_explicit' })],
      'chat_2',
    );

    const [after] = rows.forUser('user_1');
    expect(rows.forUser('user_1')).toHaveLength(1);
    expect(after).toMatchObject({
      name: 'launch-budget',
      title: saved.title,
      description: saved.description,
      body: saved.body,
      conversationId: null,
      source: 'user_explicit',
    });
    expect(after.lastReferencedAt.getTime()).toBeGreaterThan(
      new Date('2026-01-01T00:00:00Z').getTime(),
    );
  });

  it('newer explicit text from a chat replaces explicit text learned in an earlier chat', async () => {
    const { store: rows, service } = setup([
      ['budget is 40k', BASE],
      ['budget is now 50k', above],
    ]);
    await store(
      service,
      [extracted('The launch budget is 40k euros.', { type: 'fact', source: 'user_explicit' })],
      'chat_1',
    );

    await store(
      service,
      [extracted('The launch budget is now 50k euros.', { type: 'fact', source: 'user_explicit' })],
      'chat_2',
    );

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({
        name: 'the-launch-budget-is-40k-euros',
        body: 'The launch budget is now 50k euros.',
        source: 'user_explicit',
        conversationId: 'chat_2',
      }),
    ]);
  });

  it('takes the expiry of newer text that has one, where the old text had none', async () => {
    const { store: rows, service } = setup([
      ['standup moved', BASE],
      ['standup is at', above],
    ]);
    await store(service, [extracted('Standup moved to 10am.', { type: 'context' })]);
    const expiresAt = '2030-01-01T00:00:00.000Z';

    await store(service, [extracted('Standup is at 10am now.', { type: 'context', expiresAt })]);

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({ body: 'Standup is at 10am now.', expiresAt: new Date(expiresAt) }),
    ]);
  });

  it.each([
    ['all zero', [0, 0, 0, 0, 0, 0, 0, 0]],
    ['not finite', [Number.NaN, 0, 0, 0, 0, 0, 0, 0]],
  ])(
    'stores without an embedding, and merges nothing, when the vector is %s',
    async (_, vector) => {
      const { store: rows, service } = setup([
        ['short answers', BASE],
        ['concise replies', vector],
      ]);
      await store(service, [extracted('Prefers short answers.')]);

      await store(service, [extracted('Likes concise replies over long ones.')]);

      const [, added] = rows.forUser('user_1');
      expect(rows.forUser('user_1')).toHaveLength(2);
      expect(rows.embeddings.has(added.id)).toBe(false);
    },
  );

  it(`sends at most ${MEMORY_EMBEDDING_TEXT_MAX_CHARS} characters to the embedding model`, async () => {
    const { embedder, service } = setup();
    const body = `Long note. ${'界'.repeat(MEMORY_EMBEDDING_TEXT_MAX_CHARS * 2)}`;

    await store(service, [extracted(body)]);
    await service.getForInjection({ userId: 'user_1', organizationId: 'org_1', query: body });

    expect(embedder.calls).toHaveLength(2);
    for (const [text] of embedder.calls) {
      expect(text.length).toBeLessThanOrEqual(MEMORY_EMBEDDING_TEXT_MAX_CHARS);
    }
  });

  describe('store time budget', () => {
    afterEach(() => jest.useRealTimers());

    it(`stores without an embedding when embedding takes over ${STORE_EMBEDDING_TIMEOUT_MS} ms`, async () => {
      const { store: rows, embedder, service } = setup([['short answers', BASE]]);
      jest.useFakeTimers();
      embedder.delayMs = STORE_EMBEDDING_TIMEOUT_MS * 2;
      let settled = false;

      const saving = store(service, [extracted('Prefers short answers.')]).finally(
        () => (settled = true),
      );
      await jest.advanceTimersByTimeAsync(STORE_EMBEDDING_TIMEOUT_MS - 1);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);

      await expect(saving).resolves.toBe(1);
      expect(embedder.aborted).toBe(1);
      expect(rows.forUser('user_1')).toEqual([
        expect.objectContaining({ body: 'Prefers short answers.' }),
      ]);
      expect(rows.embeddings.size).toBe(0);
    });
  });

  it('keeps the existing source and type when inferred text replaces inferred text', async () => {
    const { store: rows, service } = setup([
      ['short answers', BASE],
      ['concise replies', above],
    ]);
    await store(service, [extracted('Prefers short answers.', { source: 'meeting' })]);

    await store(service, [extracted('Likes concise replies over long ones.')]);

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({
        source: 'meeting',
        type: 'preference',
        body: 'Likes concise replies over long ones.',
      }),
    ]);
  });

  it('takes the expiry of the text it keeps', async () => {
    const { store: rows, service } = setup([
      ['standup moved', BASE],
      ['standup is at', above],
    ]);
    await store(service, [
      extracted('Standup moved to 10am.', {
        type: 'context',
        expiresAt: '2030-01-01T00:00:00.000Z',
      }),
    ]);

    await store(service, [extracted('Standup is at 10am now.', { type: 'context' })]);

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({ body: 'Standup is at 10am now.', expiresAt: null }),
    ]);
  });

  it('forgetting the newer chat forgets text that came from it, but not an explicit memory it only touched', async () => {
    const { store: rows, service } = setup([
      ['short answers', BASE],
      ['concise replies', above],
      ['tea, never coffee', [0, 0, 0, 0, 0, 1, 0, 0]],
      ['has tea instead', [0, 0, 0, 0, 0, 0.95, Math.sqrt(1 - 0.95 ** 2), 0]],
    ]);
    await store(service, [extracted('Prefers short answers.')], 'chat_1');
    await store(
      service,
      [extracted('Drinks tea, never coffee.', { source: 'user_explicit' })],
      'chat_1',
    );
    await store(
      service,
      [
        extracted('Likes concise replies over long ones.'),
        extracted("Doesn't drink coffee; always has tea instead."),
      ],
      'chat_2',
    );

    await service.forgetConversation('user_1', 'chat_2');

    expect(rows.forUser('user_1')).toEqual([
      expect.objectContaining({ body: 'Drinks tea, never coffee.', conversationId: 'chat_1' }),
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

  it('keeps the embedding when a rewrite with the same text fails to embed', async () => {
    const { store: rows, embedder, service } = setup([['short answers', BASE]]);
    const answers = {
      name: 'answers',
      title: 'Answers',
      description: 'Prefers short answers',
      type: 'preference' as const,
      body: 'Prefers short answers.',
    };
    await service.write('user_1', 'org_1', answers);
    embedder.fail = true;

    await service.write('user_1', 'org_1', { ...answers, type: 'fact' });

    expect(rows.forUser('user_1')).toEqual([expect.objectContaining({ type: 'fact' })]);
    expect(rows.embeddings.get(rows.rows[0].id)).toEqual(BASE);
  });

  it('keeps the embedding when an explicit write of an exact copy fails to embed', async () => {
    const { store: rows, embedder, service } = setup([['short answers', BASE]]);
    const answers = {
      title: 'Answers',
      description: 'Prefers short answers',
      type: 'preference' as const,
      body: 'Prefers short answers.',
    };
    await service.write('user_1', 'org_1', answers);
    embedder.fail = true;

    const { created } = await service.write('user_1', 'org_1', answers);

    expect(created).toBe(false);
    expect(rows.embeddings.get(rows.rows[0].id)).toEqual(BASE);
  });

  it('gives an exact copy without an embedding the one just made', async () => {
    const { store: rows, embedder, service } = setup([['short answers', BASE]]);
    embedder.fail = true;
    await store(service, [extracted('Prefers short answers.')], 'chat_1');
    expect(rows.embeddings.size).toBe(0);
    embedder.fail = false;

    await store(service, [extracted('Prefers short answers.')], 'chat_2');

    expect(rows.forUser('user_1')).toEqual([expect.objectContaining({ conversationId: 'chat_2' })]);
    expect(rows.embeddings.get(rows.rows[0].id)).toEqual(BASE);
  });

  it('never replaces the embedding an exact copy already has', async () => {
    const { store: rows, service } = setup([['short answers', BASE]]);
    await store(service, [extracted('Prefers short answers.')], 'chat_1');
    rows.embeddings.set(rows.rows[0].id, vectorAt(0.5));

    await store(service, [extracted('Prefers short answers.')], 'chat_2');

    expect(rows.embeddings.get(rows.rows[0].id)).toEqual(vectorAt(0.5));
  });

  it('leaves an exact copy whose title differs from the embedded text without one', async () => {
    const { store: rows, embedder, service } = setup([['short answers', BASE]]);
    embedder.fail = true;
    await service.write('user_1', 'org_1', {
      title: 'Answers',
      description: 'How long answers should be',
      type: 'preference',
      body: 'Prefers short answers.',
    });
    embedder.fail = false;

    await store(service, [extracted('Prefers short answers.')]);

    expect(rows.forUser('user_1')).toHaveLength(1);
    expect(rows.embeddings.size).toBe(0);
  });
});

describe('UserMemoryService.embedMissing', () => {
  async function unembedded(count: number) {
    const ctx = setup([['short answers', BASE]]);
    ctx.embedder.fail = true;
    await store(
      ctx.service,
      Array.from({ length: count }, (_, i) => extracted(`Remembers fact number ${i}.`)),
    );
    ctx.embedder.fail = false;
    ctx.embedder.calls = [];
    expect(ctx.store.embeddings.size).toBe(0);
    return ctx;
  }

  it('embeds memories saved without one, at most maxRows per run', async () => {
    const { store: rows, embedder, service } = await unembedded(3);

    const first = await service.embedMissing({ maxRows: 2, timeoutMs: 10_000 });

    expect(first).toEqual({ embedded: 2, skipped: 0, failed: 0, remaining: 1 });
    expect(embedder.calls.flat()).toHaveLength(2);
    expect(rows.embeddings.size).toBe(2);

    const second = await service.embedMissing({ maxRows: 2, timeoutMs: 10_000 });

    expect(second).toEqual({ embedded: 1, skipped: 0, failed: 0, remaining: 0 });
    expect(rows.embeddings.size).toBe(3);
  });

  it('skips without calling the provider when embedding is unavailable', async () => {
    const { store: rows, embedder, service } = await unembedded(2);
    embedder.available = false;

    await expect(service.embedMissing()).resolves.toBeNull();

    expect(embedder.calls).toHaveLength(0);
    expect(rows.embeddings.size).toBe(0);
  });

  it('leaves memories that fail to embed for the next run', async () => {
    const { store: rows, embedder, service } = await unembedded(2);
    embedder.fail = true;

    const stats = await service.embedMissing();

    expect(stats).toEqual({ embedded: 0, skipped: 0, failed: 2, remaining: 2 });
    expect(rows.embeddings.size).toBe(0);
  });

  it('stops at its time budget, aborting the request in flight', async () => {
    const { store: rows, embedder, service } = await unembedded(2);
    embedder.delayMs = 60_000;

    const stats = await service.embedMissing({ maxRows: 10, timeoutMs: 20 });

    expect(embedder.aborted).toBe(1);
    expect(stats).toEqual({ embedded: 0, skipped: 0, failed: 0, remaining: 2 });
    expect(rows.embeddings.size).toBe(0);
  });

  it('returns null and logs a summary when the run fails', async () => {
    const { store: rows, service } = await unembedded(1);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    rows.countMissingEmbeddings = async () => {
      throw new Error('connection terminated');
    };

    await expect(service.embedMissing()).resolves.toBeNull();

    expect(warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n')).toContain(
      'connection terminated',
    );
    warn.mockRestore();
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

  it('ranks exactly as by keywords when the query vector is unusable', async () => {
    const { service, embedder, store: rows } = await seeded();
    embedder.fallback = [0, 0, 0, 0, 0, 0, 0, 0];

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'Something with no registered vector',
    });

    expect(memories.map((memory) => memory.content)).toEqual(keywordOrder);
    expect(rows.similarityReads).toEqual([]);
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

  describe('time budget', () => {
    afterEach(() => jest.useRealTimers());

    it(`aborts a slow query embedding after ${QUERY_EMBEDDING_BUDGET_MS} ms and ranks by keywords`, async () => {
      const { service, embedder, store: rows } = await seeded();
      jest.useFakeTimers();
      embedder.delayMs = QUERY_EMBEDDING_BUDGET_MS * 3;
      let settled = false;

      const read = service
        .getForInjection({ userId: 'user_1', organizationId: 'org_1', query })
        .finally(() => (settled = true));
      await jest.advanceTimersByTimeAsync(QUERY_EMBEDDING_BUDGET_MS - 1);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      const { memories } = await read;

      expect(memories.map((memory) => memory.content)).toEqual(keywordOrder);
      // The provider request was cancelled, not left running, and never retried.
      expect(embedder.aborted).toBe(1);
      expect(embedder.options.at(-1)).toMatchObject({
        maxRetries: 0,
        cacheTtlSeconds: QUERY_EMBEDDING_CACHE_TTL_SECONDS,
      });
      await jest.advanceTimersByTimeAsync(QUERY_EMBEDDING_BUDGET_MS * 3);
      expect(rows.similarityReads).toEqual([]);
    });

    it('ranks by meaning when the embedding answers within the budget', async () => {
      const { service, embedder } = await seeded();
      jest.useFakeTimers();
      embedder.delayMs = QUERY_EMBEDDING_BUDGET_MS - 50;

      const read = service.getForInjection({ userId: 'user_1', organizationId: 'org_1', query });
      await jest.advanceTimersByTimeAsync(QUERY_EMBEDDING_BUDGET_MS - 50);
      const { memories } = await read;

      expect(embedder.aborted).toBe(0);
      expect(memories[0].content).toBe('The launch budget is 40k euros');
    });
  });

  it('counts how each read ranked, for the periodic summary', async () => {
    const { service, embedder } = await seeded();
    const stats = (service as unknown as { rankingStats: SemanticRankingStats }).rankingStats;
    const read = () =>
      service.getForInjection({ userId: 'user_1', organizationId: 'org_1', query });

    await read();
    embedder.fail = true;
    await read();
    embedder.available = false;
    await read();
    await service.getForInjection({ userId: 'user_1', organizationId: 'org_1' });

    expect(stats.snapshot()).toEqual({ ranked: 1, timeout: 0, failed: 1, unavailable: 1 });
  });

  it('logs a failed similarity query without the query vector', async () => {
    const { service, store: rows } = await seeded();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    rows.listSimilarities = async () => {
      throw Object.assign(
        new Error(
          'Failed query: select 1 - ("embedding" <=> $1::vector)\nparams: [0.123456,0.654321]',
        ),
        {
          cause: Object.assign(
            new Error('invalid input syntax for type vector: "[0.123456,0.654321,0.5,0.25]"'),
            { code: '22P02' },
          ),
        },
      );
    };

    const { memories } = await service.getForInjection({
      userId: 'user_1',
      organizationId: 'org_1',
      query,
    });

    expect(memories.map((memory) => memory.content)).toEqual(keywordOrder);
    const logged = warn.mock.calls.map((call) => call.map(String).join(' ')).join('\n');
    expect(logged).toContain('22P02');
    expect(logged).not.toContain('0.123456');
    warn.mockRestore();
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
    const { service, embedder } = await seeded();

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
        match: 'semantic',
        score: expect.closeTo(0.7, 5),
      },
      {
        name: 'the-marketing-budget-is-15k-euros',
        description: 'The marketing budget is 15k euros',
        type: 'fact',
        match: 'semantic',
        score: expect.closeTo(0.5, 5),
      },
    ]);
    // A search query is cached briefly, not for the 30 days memory texts get.
    expect(embedder.options.at(-1)).toMatchObject({
      cacheTtlSeconds: QUERY_EMBEDDING_CACHE_TTL_SECONDS,
    });
  });

  it('adds keyword matches among memories without an embedding, once each', async () => {
    const { service, store: rows } = await seeded();
    await rows.insert({
      userId: 'user_1',
      organizationId: 'org_1',
      name: 'travel-spend-limit',
      title: 'Travel spend limit',
      description: 'The travel spend limit is 2k euros',
      type: 'fact',
      body: 'The travel spend limit is 2k euros',
      source: 'conversation',
      contentFingerprint: 'fp-travel',
    });

    const result = await service.search({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'How much can we spend on the budget?',
    });

    expect(result.mode).toBe('semantic');
    expect(result.results.map(({ name, match }) => [name, match])).toEqual([
      ['the-launch-budget-is-40k-euros', 'semantic'],
      ['the-marketing-budget-is-15k-euros', 'semantic'],
      ['travel-spend-limit', 'keyword'],
    ]);
  });

  it('still returns an exact keyword match whose meaning scored below the floor', async () => {
    const { service } = await seeded();

    const result = await service.search({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'How much can we spend in Lisbon?',
    });

    expect(result.mode).toBe('semantic');
    expect(result.results.map(({ name, match }) => [name, match])).toEqual([
      ['the-launch-budget-is-40k-euros', 'semantic'],
      ['the-marketing-budget-is-15k-euros', 'semantic'],
      ['lives-in-lisbon', 'keyword'],
    ]);
  });

  it('falls back to keyword search when no memory is close enough in meaning', async () => {
    const { service } = await seeded();

    const result = await service.search({
      userId: 'user_1',
      organizationId: 'org_1',
      query: 'Lisbon',
    });

    expect(result).toEqual({
      mode: 'keyword',
      results: [expect.objectContaining({ name: 'lives-in-lisbon', match: 'keyword' })],
    });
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
