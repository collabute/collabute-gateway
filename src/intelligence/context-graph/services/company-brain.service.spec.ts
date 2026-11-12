import { companyBrainChunks, companyBrainSources } from '@/database/schema/context-memory';
import { CompanyBrainService } from './company-brain.service';

type Call = { method: string; args: unknown[] };

/**
 * A drizzle stand-in: every builder method records its call and returns the
 * chain; awaiting a chain resolves to the next queued result.
 */
function fakeDb(results: unknown[][]) {
  const calls: Call[] = [];
  const next = () => results.shift() ?? [];
  const chain = (): unknown =>
    new Proxy(
      {},
      {
        get(_target, prop: string) {
          if (prop === 'then') {
            const value = next();
            return (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
              value instanceof Error ? reject(value) : resolve(value);
          }
          return (...args: unknown[]) => {
            calls.push({ method: prop, args });
            return chain();
          };
        },
      },
    );
  const db = {
    select: (...args: unknown[]) => (calls.push({ method: 'select', args }), chain()),
    insert: (...args: unknown[]) => (calls.push({ method: 'insert', args }), chain()),
    update: (...args: unknown[]) => (calls.push({ method: 'update', args }), chain()),
    delete: (...args: unknown[]) => (calls.push({ method: 'delete', args }), chain()),
    transaction: async (fn: (tx: unknown) => Promise<unknown>) => fn(db),
  };
  const valuesFor = (table: unknown) => {
    const index = calls.findIndex((call) => call.method === 'insert' && call.args[0] === table);
    return calls.slice(index + 1).find((call) => call.method === 'values')?.args[0];
  };
  return { db, calls, valuesFor };
}

const storedSource = {
  id: 'brain_x',
  organizationId: 'org_1',
  createdBy: 'user_1',
  title: 'Planning transcript',
  sourceType: 'meeting_transcript',
  sourceRef: null,
  meetingId: null,
  tags: ['planning'],
  status: 'ready',
  content: 'x',
  contentHash: 'hash',
  characterCount: 42,
  chunkCount: 1,
  version: 1,
  removedBy: null,
  removedAt: null,
  createdAt: new Date('2026-07-29T00:00:00.000Z'),
  updatedAt: new Date('2026-07-29T00:00:00.000Z'),
};

describe('CompanyBrainService', () => {
  it('stores exact source chunks with tenant scope and a deterministic idempotent id', async () => {
    const exactContent = '  Speaker A: preserve this exact context.\n';
    // existing lookup → none; insert source → stored; delete chunks; insert chunks
    const { db, valuesFor } = fakeDb([[], [storedSource], [], []]);
    const embeddingService = {
      isAvailable: jest.fn().mockReturnValue(true),
      embedBatch: jest.fn().mockResolvedValue([[0.1, 0.2]]),
    };
    const service = new CompanyBrainService({ db } as never, embeddingService as never);

    const summary = await service.ingest({
      organizationId: 'org_1',
      createdBy: 'user_1',
      title: 'Planning transcript',
      content: exactContent,
      sourceType: 'meeting_transcript',
      tags: ['planning', 'planning'],
      idempotencyKey: 'meeting-2026-07-29',
    });

    const source = valuesFor(companyBrainSources) as Record<string, unknown>;
    expect(source).toMatchObject({
      organizationId: 'org_1',
      createdBy: 'user_1',
      title: 'Planning transcript',
      tags: ['planning'],
      content: exactContent,
      characterCount: exactContent.length,
    });
    expect(String(source.id)).toMatch(/^brain_[a-f0-9]{24}$/);
    expect(valuesFor(companyBrainChunks)).toEqual([
      expect.objectContaining({
        sourceId: source.id,
        organizationId: 'org_1',
        content: exactContent,
        embedding: [0.1, 0.2],
      }),
    ]);
    expect(summary.createdAt).toBe('2026-07-29T00:00:00.000Z');
  });

  it('returns an existing identical import without embedding or rewriting it', async () => {
    const { db, calls } = fakeDb([[storedSource]]);
    const embeddingService = {
      isAvailable: jest.fn(() => true),
      embedBatch: jest.fn(),
    };
    const service = new CompanyBrainService({ db } as never, embeddingService as never);

    const summary = await service.ingest({
      organizationId: 'org_1',
      createdBy: 'user_1',
      title: 'Planning transcript',
      content: 'same text',
      sourceType: 'meeting_transcript',
    });

    expect(summary.id).toBe('brain_x');
    expect(embeddingService.embedBatch).not.toHaveBeenCalled();
    expect(calls.some((call) => call.method === 'insert')).toBe(false);
  });

  it('stores the exact source for lexical retrieval when embedding fails', async () => {
    const { db, valuesFor } = fakeDb([[], [storedSource], [], []]);
    const embeddingService = {
      isAvailable: jest.fn(() => true),
      embedBatch: jest.fn().mockRejectedValue(new Error('rate limited')),
    };
    const service = new CompanyBrainService({ db } as never, embeddingService as never);

    await service.ingest({
      organizationId: 'org_1',
      createdBy: 'user_1',
      title: 'Notes',
      content: 'Some notes',
      sourceType: 'notes',
    });

    expect(valuesFor(companyBrainChunks)).toEqual([
      expect.objectContaining({ content: 'Some notes', embedding: null }),
    ]);
  });

  it('falls back to lexical retrieval when vector search has no matches', async () => {
    const hit = {
      sourceId: 'brain_x',
      sourceTitle: 'Planning transcript',
      sourceType: 'meeting_transcript',
      chunkIndex: 0,
      excerpt: 'pricing plan',
      score: '0.5',
    };
    const { db, calls } = fakeDb([[], [hit]]);
    const service = new CompanyBrainService(
      { db } as never,
      {
        isAvailable: () => true,
        embed: jest.fn().mockResolvedValue([0.1]),
      } as never,
    );

    const results = await service.search({
      organizationId: 'org_1',
      query: 'pricing plan',
    });

    expect(results).toEqual([expect.objectContaining({ sourceId: 'brain_x', score: 0.5 })]);
    expect(calls.filter((call) => call.method === 'select')).toHaveLength(2);
  });

  it('returns nothing for an empty query', async () => {
    const { db, calls } = fakeDb([]);
    const service = new CompanyBrainService({ db } as never, { isAvailable: () => false } as never);
    await expect(service.search({ organizationId: 'org_1', query: '  ' })).resolves.toEqual([]);
    expect(calls).toHaveLength(0);
  });
});
