import { FakeMemoryEmbedder, vectorAt } from '../../../test/mocks/memory-embedder.fake';
import { FakeUserMemoryStore } from '../../../test/mocks/user-memory-store.fake';
import {
  backfillApplyRefusal,
  parseBackfillCliArgs,
  postgresHostOf,
} from './memory-embedding-backfill.cli';
import {
  MAX_CONSECUTIVE_FAILED_BATCHES,
  backfillMemoryEmbeddings,
} from './memory-embedding-backfill';
import { memoryEmbeddingText } from './user-memory.text';

async function seed(count: number, userId = 'user_1') {
  const store = new FakeUserMemoryStore(['user_1', 'user_2']);
  for (let i = 0; i < count; i += 1) {
    await store.insert({
      id: `mem_${String(i).padStart(3, '0')}`,
      userId,
      name: `memory-${i}`,
      title: `Memory ${i}`,
      description: `Description ${i}`,
      type: 'fact',
      body: `Body of memory ${i}`,
      source: 'conversation',
      contentFingerprint: `fp-${i}`,
      createdAt: new Date('2026-01-01T00:00:00Z'),
      updatedAt: new Date('2026-01-01T00:00:00Z'),
    });
  }
  return store;
}

describe('backfillMemoryEmbeddings', () => {
  it('embeds every memory without an embedding, in batches', async () => {
    const store = await seed(5);
    const embedder = new FakeMemoryEmbedder([['memory 3', vectorAt(0.5)]]);

    const stats = await backfillMemoryEmbeddings({
      target: store,
      embedder,
      dryRun: false,
      batchSize: 2,
    });

    expect(embedder.calls.map((batch) => batch.length)).toEqual([2, 2, 1]);
    expect(embedder.calls[0][0]).toBe(
      memoryEmbeddingText({
        title: 'Memory 0',
        description: 'Description 0',
        body: 'Body of memory 0',
      }),
    );
    expect(stats).toMatchObject({ missing: 5, batches: 3, embedded: 5, skipped: 0, failed: 0 });
    expect(store.embeddings.size).toBe(5);
    expect(store.embeddings.get('mem_003')).toEqual(vectorAt(0.5));
  });

  it('only embeds rows still missing one, so a rerun does nothing', async () => {
    const store = await seed(3);
    store.embeddings.set('mem_001', vectorAt(0.9));
    const embedder = new FakeMemoryEmbedder();

    const first = await backfillMemoryEmbeddings({ target: store, embedder, dryRun: false });
    const second = await backfillMemoryEmbeddings({ target: store, embedder, dryRun: false });

    expect(first).toMatchObject({ missing: 2, embedded: 2 });
    expect(store.embeddings.get('mem_001')).toEqual(vectorAt(0.9));
    expect(second).toMatchObject({ missing: 0, batches: 0, embedded: 0 });
    expect(embedder.calls).toHaveLength(1);
  });

  it('keeps updated_at, and skips a row that changed while it was embedding', async () => {
    const store = await seed(2);
    const before = store.rows.map((row) => row.updatedAt.getTime());
    const embedder = new FakeMemoryEmbedder();
    const embedBatch = embedder.embedBatch.bind(embedder);
    embedder.embedBatch = async (texts) => {
      // A write lands on mem_001 mid-batch (its own embedding failed).
      await store.update('user_1', 'mem_001', { body: 'Rewritten' });
      return embedBatch(texts);
    };

    const stats = await backfillMemoryEmbeddings({ target: store, embedder, dryRun: false });

    expect(stats).toMatchObject({ embedded: 1, skipped: 1 });
    expect(store.embeddings.has('mem_000')).toBe(true);
    expect(store.embeddings.has('mem_001')).toBe(false);
    expect(store.rows[0].updatedAt.getTime()).toBe(before[0]);
  });

  it('a dry run counts what it would embed and neither embeds nor writes', async () => {
    const store = await seed(5);
    const embedder = new FakeMemoryEmbedder();

    const stats = await backfillMemoryEmbeddings({
      target: store,
      embedder,
      dryRun: true,
      batchSize: 2,
    });

    expect(stats).toMatchObject({
      dryRun: true,
      missing: 5,
      batches: 3,
      wouldEmbed: 5,
      embedded: 0,
    });
    expect(embedder.calls).toHaveLength(0);
    expect(store.embeddings.size).toBe(0);
  });

  it('a dry run needs no embedding key', async () => {
    const store = await seed(1);

    await expect(
      backfillMemoryEmbeddings({ target: store, embedder: null, dryRun: true }),
    ).resolves.toMatchObject({ wouldEmbed: 1 });
    await expect(
      backfillMemoryEmbeddings({ target: store, embedder: null, dryRun: false }),
    ).rejects.toThrow('OPENROUTER_API_KEY');
  });

  it('retries a failed batch one by one, so one bad memory doesn’t hold back the rest', async () => {
    const store = await seed(3);
    const embedder = new FakeMemoryEmbedder();
    embedder.failWhen = (texts) => texts.some((text) => text.includes('memory 1'));
    const log: string[] = [];

    const first = await backfillMemoryEmbeddings({
      target: store,
      embedder,
      dryRun: false,
      batchSize: 2,
      log: (line) => log.push(line),
    });

    expect(embedder.calls.map((batch) => batch.length)).toEqual([2, 1, 1, 1]);
    expect(first).toMatchObject({ batches: 2, embedded: 2, failed: 1, failedIds: ['mem_001'] });
    expect([...store.embeddings.keys()].sort()).toEqual(['mem_000', 'mem_002']);
    expect(log.join('\n')).toContain('mem_001');

    // A rerun only retries the memory still missing one.
    const second = await backfillMemoryEmbeddings({ target: store, embedder, dryRun: false });
    expect(second).toMatchObject({ missing: 1, embedded: 0, failedIds: ['mem_001'] });
  });

  it(`stops after ${MAX_CONSECUTIVE_FAILED_BATCHES} batches in a row fail entirely`, async () => {
    const store = await seed(10);
    const embedder = new FakeMemoryEmbedder();
    embedder.fail = true;

    await expect(
      backfillMemoryEmbeddings({ target: store, embedder, dryRun: false, batchSize: 1 }),
    ).rejects.toThrow(`Stopped after ${MAX_CONSECUTIVE_FAILED_BATCHES} batches in a row`);
    // Each batch: the batch request, then one request per memory.
    expect(embedder.calls).toHaveLength(MAX_CONSECUTIVE_FAILED_BATCHES * 2);
  });

  it('reads at most maxRows memories', async () => {
    const store = await seed(5);
    const embedder = new FakeMemoryEmbedder();

    const stats = await backfillMemoryEmbeddings({
      target: store,
      embedder,
      dryRun: false,
      batchSize: 2,
      maxRows: 3,
    });

    expect(embedder.calls.map((batch) => batch.length)).toEqual([2, 1]);
    expect(stats).toMatchObject({ missing: 5, batches: 2, embedded: 3 });
    expect([...store.embeddings.keys()].sort()).toEqual(['mem_000', 'mem_001', 'mem_002']);
  });

  it('writes nothing more once its signal aborts', async () => {
    const store = await seed(4);
    const embedder = new FakeMemoryEmbedder();
    const controller = new AbortController();
    const embedBatch = embedder.embedBatch.bind(embedder);
    embedder.embedBatch = async (texts, options) => {
      controller.abort();
      return embedBatch(texts, options);
    };

    const stats = await backfillMemoryEmbeddings({
      target: store,
      embedder,
      dryRun: false,
      batchSize: 2,
      signal: controller.signal,
    });

    expect(embedder.calls).toHaveLength(1);
    expect(embedder.options[0]).toEqual({ signal: controller.signal, cacheTtlSeconds: 0 });
    expect(stats).toMatchObject({ batches: 1, embedded: 0, failed: 0 });
    expect(store.embeddings.size).toBe(0);
  });

  it('aborts the request in flight and skips the one-by-one retry when its signal aborts', async () => {
    const store = await seed(3);
    const embedder = new FakeMemoryEmbedder();
    embedder.delayMs = 60_000;

    const stats = await backfillMemoryEmbeddings({
      target: store,
      embedder,
      dryRun: false,
      signal: AbortSignal.timeout(20),
    });

    expect(embedder.calls).toHaveLength(1);
    expect(embedder.aborted).toBe(1);
    expect(stats).toMatchObject({ embedded: 0, failed: 0 });
  });

  it('rejects batch sizes the embedding service does not take', async () => {
    const store = await seed(1);
    await expect(
      backfillMemoryEmbeddings({ target: store, embedder: null, dryRun: true, batchSize: 21 }),
    ).rejects.toThrow('batchSize');
  });
});

describe('backfill CLI arguments', () => {
  it('defaults to a dry run of 20 per batch', () => {
    expect(parseBackfillCliArgs([])).toEqual({ mode: 'dry-run', batchSize: 20, confirmHost: null });
    expect(parseBackfillCliArgs(['--dry-run']).mode).toBe('dry-run');
  });

  it('parses --apply, --confirm and --batch-size', () => {
    expect(parseBackfillCliArgs(['--apply', '--confirm=db.example', '--batch-size=5'])).toEqual({
      mode: 'apply',
      batchSize: 5,
      confirmHost: 'db.example',
    });
  });

  it('rejects conflicting modes, bad batch sizes and unknown flags', () => {
    expect(() => parseBackfillCliArgs(['--apply', '--dry-run'])).toThrow('only one');
    expect(() => parseBackfillCliArgs(['--batch-size=0'])).toThrow('Invalid');
    expect(() => parseBackfillCliArgs(['--batch-size=50'])).toThrow('Invalid');
    expect(() => parseBackfillCliArgs(['--batch-size=2x'])).toThrow('Invalid');
    expect(() => parseBackfillCliArgs(['--yes'])).toThrow('Unknown argument');
  });

  it('writes off localhost only to the confirmed host', () => {
    const host = postgresHostOf('postgresql://db.example:5432/app');
    expect(host).toBe('db.example');
    expect(backfillApplyRefusal(host, null)).toContain('--confirm=db.example');
    expect(backfillApplyRefusal(host, 'other.example')).toContain('does not match');
    expect(backfillApplyRefusal(host, 'DB.example')).toBeNull();
    expect(backfillApplyRefusal(postgresHostOf('postgresql://localhost/app'), null)).toBeNull();
  });
});
