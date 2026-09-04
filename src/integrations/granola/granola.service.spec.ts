import { BadRequestException } from '@nestjs/common';

// CompanyBrainService transitively loads ESM-only AI SDK packages; the
// service under test only needs its DI token.
jest.mock('@/intelligence/context-graph/services/company-brain.service', () => ({
  CompanyBrainService: class CompanyBrainService {},
}));

import { GranolaService } from './granola.service';

/**
 * Chainable Drizzle stand-in: every builder method returns the chain, and
 * awaiting it pops the next queued result. Transactions reuse the same chain.
 */
function createFakeDb(results: unknown[]) {
  const calls: Array<{ method: string; args: unknown[] }> = [];
  const chain: Record<string, unknown> = {};
  const record =
    (method: string) =>
    (...args: unknown[]) => {
      calls.push({ method, args });
      return chain;
    };
  for (const method of [
    'select',
    'from',
    'where',
    'orderBy',
    'limit',
    'insert',
    'values',
    'returning',
    'onConflictDoNothing',
    'onConflictDoUpdate',
    'update',
    'set',
    'delete',
  ]) {
    chain[method] = record(method);
  }
  chain.then = (resolve: (value: unknown) => void) => resolve(results.shift());
  chain.transaction = async (fn: (tx: unknown) => Promise<void>) => fn(chain);
  return { db: chain, calls };
}

const job = {
  id: 'job_1',
  organizationId: 'org_1',
  userId: 'user_1',
  source: 'api' as const,
  status: 'running' as const,
  listCursor: null,
  listExhausted: true,
  total: 2,
  imported: 0,
  skipped: 0,
  failed: 0,
  error: null,
  startedAt: new Date('2026-09-01T00:00:00Z'),
  completedAt: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const connection = {
  id: 'conn_1',
  organizationId: 'org_1',
  userId: 'user_1',
  encryptedApiKey: 'enc',
  keyLastFour: 'abcd',
  validatedAt: new Date(),
  lastError: null,
  createdAt: new Date(),
  updatedAt: new Date(),
};

const pendingItem = (externalId: string) => ({
  id: `item_${externalId}`,
  jobId: 'job_1',
  externalId,
  title: 'Untitled Granola note',
  content: null,
  metadata: null,
  status: 'pending' as const,
  error: null,
  createdAt: new Date(),
  updatedAt: new Date(),
});

function createService(results: unknown[], overrides: Partial<Record<string, unknown>> = {}) {
  const fake = createFakeDb(results);
  const ingest = jest.fn();
  const getNote = jest.fn();
  const send = jest.fn();
  const service = new GranolaService(
    fake as never,
    { encrypt: (value: string) => `enc:${value}`, decrypt: () => 'grn_secret' } as never,
    {
      getNote,
      validateKey: jest.fn(),
      listNotes: jest.fn(),
      listAllFolders: jest.fn(),
      ...overrides,
    } as never,
    { ingest } as never,
    { send } as never,
  );
  return { service, fake, ingest, getNote, send };
}

describe('GranolaService.ingestNextBatch', () => {
  it('ingests each note with a stable granola source ref and counts unchanged notes as skipped', async () => {
    const { service, ingest, getNote } = createService([
      [job], // findJobById
      [pendingItem('not_a'), pendingItem('not_b')], // pending select
      [connection], // requireApiKey
      undefined, // settle item a: update item
      undefined, // settle item a: update job
      undefined, // settle item b: update item
      undefined, // settle item b: update job
      [{ remaining: 0 }],
    ]);
    getNote.mockImplementation(async (_key: string, id: string) => ({
      id,
      title: `Note ${id}`,
      created_at: '2026-08-01T00:00:00Z',
      updated_at: '2026-08-01T00:00:00Z',
      summary_markdown: 'summary',
    }));
    ingest
      .mockResolvedValueOnce({ updatedAt: '2026-09-02T00:00:00Z' }) // fresh write
      .mockResolvedValueOnce({ updatedAt: '2026-01-01T00:00:00Z' }); // pre-existing, unchanged

    const progress = await service.ingestNextBatch('job_1', 20);

    expect(progress).toEqual({ processed: 2, remaining: 0 });
    expect(ingest).toHaveBeenCalledTimes(2);
    expect(ingest.mock.calls[0][0]).toMatchObject({
      organizationId: 'org_1',
      createdBy: 'user_1',
      sourceType: 'notes',
      sourceRef: 'granola:not_a',
      idempotencyKey: 'granola:not_a',
      tags: ['granola'],
    });
    expect(ingest.mock.calls[1][0]).toMatchObject({ sourceRef: 'granola:not_b' });
  });

  it('marks a note failed without aborting the batch when Granola returns an error', async () => {
    const { service, ingest, getNote, fake } = createService([
      [job],
      [pendingItem('not_a'), pendingItem('not_b')],
      [connection],
      undefined,
      undefined,
      undefined,
      undefined,
      [{ remaining: 0 }],
    ]);
    getNote
      .mockRejectedValueOnce(new Error('Granola note not found or not yet summarized.'))
      .mockResolvedValueOnce({
        id: 'not_b',
        title: 'B',
        created_at: '2026-08-01T00:00:00Z',
        updated_at: '2026-08-01T00:00:00Z',
        summary_text: 'ok',
      });
    ingest.mockResolvedValue({ updatedAt: '2026-09-02T00:00:00Z' });

    await service.ingestNextBatch('job_1', 20);

    expect(ingest).toHaveBeenCalledTimes(1);
    const itemUpdates = fake.calls
      .filter((call) => call.method === 'set')
      .map((call) => call.args[0] as Record<string, unknown>);
    expect(itemUpdates[0]).toMatchObject({
      status: 'failed',
      error: 'Granola note not found or not yet summarized.',
    });
    expect(itemUpdates[2]).toMatchObject({ status: 'imported', error: null });
  });

  it('skips notes with no summary or private notes instead of embedding an empty body', async () => {
    const { service, ingest, getNote, fake } = createService([
      [job],
      [pendingItem('not_a')],
      [connection],
      undefined,
      undefined,
      [{ remaining: 0 }],
    ]);
    getNote.mockResolvedValue({
      id: 'not_a',
      title: 'Empty',
      created_at: '2026-08-01T00:00:00Z',
      updated_at: '2026-08-01T00:00:00Z',
    });

    await service.ingestNextBatch('job_1', 20);

    expect(ingest).not.toHaveBeenCalled();
    const [itemUpdate] = fake.calls.filter((call) => call.method === 'set');
    expect(itemUpdate.args[0]).toMatchObject({ status: 'skipped' });
  });

  it('uses stored CSV content without touching the Granola API', async () => {
    const csvJob = { ...job, source: 'csv' as const };
    const { service, ingest, getNote } = createService([
      [csvJob],
      [{ ...pendingItem('csv_1'), title: 'Kickoff', content: '# Kickoff\n\n## Summary\n\nbody' }],
      undefined,
      undefined,
      [{ remaining: 0 }],
    ]);
    ingest.mockResolvedValue({ updatedAt: '2026-09-02T00:00:00Z' });

    await service.ingestNextBatch('job_1', 20);

    expect(getNote).not.toHaveBeenCalled();
    expect(ingest).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Kickoff', sourceRef: 'granola:csv_1' }),
    );
  });
});

describe('GranolaService.startJob', () => {
  it('queues a draft job and emits a unique Inngest event id', async () => {
    const draft = { ...job, status: 'draft' as const, startedAt: null };
    const queued = { ...draft, status: 'queued' as const };
    const { service, send } = createService([[draft], [queued], [queued]]);

    const view = await service.startJob('org_1', 'user_1', 'job_1');

    expect(send).toHaveBeenCalledWith({
      id: expect.stringMatching(/^granola-import\/job_1\/\d+$/),
      name: 'granola/import.requested',
      data: { jobId: 'job_1', organizationId: 'org_1' },
    });
    expect(view.status).toBe('queued');
  });

  it('requeues failed notes when resuming a failed job', async () => {
    const failed = { ...job, status: 'failed' as const, failed: 2, error: 'stopped' };
    const queued = { ...failed, status: 'queued' as const, failed: 0, error: null };
    const { service, send, fake } = createService([
      [failed],
      [queued],
      undefined,
      undefined,
      [queued],
    ]);

    await service.startJob('org_1', 'user_1', 'job_1');

    expect(send).toHaveBeenCalledTimes(1);
    const itemReset = fake.calls
      .filter((call) => call.method === 'set')
      .map((call) => call.args[0] as Record<string, unknown>);
    expect(itemReset).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ status: 'pending', error: null }),
        expect.objectContaining({ failed: 0 }),
      ]),
    );
  });

  it('re-emits for a queued job that never started a worker', async () => {
    const queued = { ...job, status: 'queued' as const };
    const { service, send } = createService([[queued], [queued]]);

    await service.startJob('org_1', 'user_1', 'job_1');

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('returns the live view when the job is already running', async () => {
    const { service, send } = createService([[job]]);
    await expect(service.startJob('org_1', 'user_1', 'job_1')).resolves.toMatchObject({
      status: 'running',
    });
    expect(send).not.toHaveBeenCalled();
  });

  it('refuses to restart a completed job', async () => {
    const { service, send } = createService([[{ ...job, status: 'completed' as const }]]);
    await expect(service.startJob('org_1', 'user_1', 'job_1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('hides jobs that belong to another user', async () => {
    const { service } = createService([[{ ...job, userId: 'someone_else' }]]);
    await expect(service.getJob('org_1', 'user_1', 'job_1')).rejects.toThrow(
      'Granola import not found',
    );
  });
});

describe('GranolaService.finalizeJob', () => {
  it('does not mark complete while notes are still pending', async () => {
    const { service, fake } = createService([[{ remaining: 4 }], undefined]);
    await service.finalizeJob('job_1');
    const sets = fake.calls
      .filter((call) => call.method === 'set')
      .map((call) => call.args[0] as Record<string, unknown>);
    expect(sets[0]).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/resume remaining notes/),
    });
  });

  it('marks complete only when nothing is pending', async () => {
    const { service, fake } = createService([[{ remaining: 0 }], undefined]);
    await service.finalizeJob('job_1');
    const [set] = fake.calls.filter((call) => call.method === 'set');
    expect(set.args[0]).toMatchObject({ status: 'completed' });
  });
});

describe('GranolaService.connect', () => {
  it('rejects keys without the grn_ prefix before calling Granola', async () => {
    const { service } = createService([]);
    await expect(service.connect('org_1', 'user_1', 'sk-live')).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it('surfaces Granola validation errors as 400s', async () => {
    const { service } = createService([], {
      validateKey: jest.fn().mockRejectedValue(new Error('Granola rejected this API key.')),
    });
    await expect(service.connect('org_1', 'user_1', 'grn_bad')).rejects.toThrow(
      'Granola rejected this API key.',
    );
  });
});
