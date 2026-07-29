import { CompanyBrainService } from './company-brain.service';

function sourceRecord(overrides: Record<string, unknown> = {}) {
  const properties = {
    id: 'brain_source_1',
    title: 'Planning transcript',
    sourceType: 'meeting_transcript',
    tags: ['planning'],
    status: 'ready',
    contentHash: 'hash',
    characterCount: 42,
    chunkCount: 1,
    version: 1,
    createdBy: 'user_1',
    createdAt: '2026-07-29T00:00:00.000Z',
    updatedAt: '2026-07-29T00:00:00.000Z',
    ...overrides,
  };
  return {
    get: jest.fn((key: string) => (key === 'source' ? { properties } : undefined)),
  };
}

describe('CompanyBrainService', () => {
  it('stores exact source chunks with tenant scope and a deterministic idempotent id', async () => {
    const exactContent = '  Speaker A: preserve this exact context.\n';
    const record = sourceRecord();
    const graphDb = {
      isAvailable: jest.fn().mockReturnValue(true),
      runQuery: jest.fn().mockResolvedValue({ records: [] }),
      runWriteQuery: jest.fn().mockResolvedValue({ records: [record] }),
    };
    const embeddingService = {
      isAvailable: jest.fn().mockReturnValue(true),
      embedBatch: jest.fn().mockResolvedValue([[0.1, 0.2]]),
    };
    const service = new CompanyBrainService(graphDb as never, embeddingService as never);

    await service.ingest({
      organizationId: 'org_1',
      createdBy: 'user_1',
      title: 'Planning transcript',
      content: exactContent,
      sourceType: 'meeting_transcript',
      tags: ['planning', 'planning'],
      idempotencyKey: 'meeting-2026-07-29',
    });

    const [query, params] = graphDb.runWriteQuery.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];
    expect(params).toMatchObject({
      orgId: 'org_1',
      createdBy: 'user_1',
      title: 'Planning transcript',
      tags: ['planning'],
      content: exactContent,
      characterCount: exactContent.length,
    });
    expect(query).toContain(
      'MERGE (source:CompanyBrainSource {id: $sourceId, organizationId: $orgId})',
    );
    expect(String(params.sourceId)).toMatch(/^brain_[a-f0-9]{24}$/);
    expect(params.chunks).toEqual([
      expect.objectContaining({
        content: exactContent,
        embedding: [0.1, 0.2],
      }),
    ]);
  });

  it('keeps semantic search constrained to the authenticated organization', async () => {
    const source = {
      properties: {
        id: 'brain_source_1',
        title: 'Planning transcript',
        sourceType: 'meeting_transcript',
      },
    };
    const chunk = {
      properties: {
        chunkIndex: 0,
        content: 'Launch is scheduled for Friday.',
      },
    };
    const graphDb = {
      isAvailable: jest.fn().mockReturnValue(true),
      runQuery: jest.fn().mockResolvedValue({
        records: [
          {
            get: (key: string) =>
              key === 'source' ? source : key === 'chunk' ? chunk : key === 'score' ? 0.91 : null,
          },
        ],
      }),
    };
    const embeddingService = {
      isAvailable: jest.fn().mockReturnValue(true),
      embed: jest.fn().mockResolvedValue([0.2, 0.3]),
    };
    const service = new CompanyBrainService(graphDb as never, embeddingService as never);

    const results = await service.search({
      organizationId: 'org_1',
      query: 'launch date',
      limit: 5,
    });

    expect(graphDb.runQuery.mock.calls[0][1]).toMatchObject({ orgId: 'org_1' });
    expect(results).toEqual([
      {
        sourceId: 'brain_source_1',
        sourceTitle: 'Planning transcript',
        sourceType: 'meeting_transcript',
        chunkIndex: 0,
        excerpt: 'Launch is scheduled for Friday.',
        score: 0.91,
      },
    ]);
  });

  it('returns an existing identical import without embedding or rewriting it', async () => {
    const existing = sourceRecord({ contentHash: 'same-hash' });
    const graphDb = {
      isAvailable: jest.fn().mockReturnValue(true),
      runQuery: jest.fn().mockResolvedValue({ records: [existing] }),
      runWriteQuery: jest.fn(),
    };
    const embeddingService = {
      isAvailable: jest.fn().mockReturnValue(true),
      embedBatch: jest.fn(),
    };
    const service = new CompanyBrainService(graphDb as never, embeddingService as never);

    const crypto = await import('crypto');
    const content = 'Identical transcript';
    const expectedHash = crypto.createHash('sha256').update(content).digest('hex');
    const baseSource = sourceRecord().get('source');
    if (!baseSource) {
      throw new Error('Expected the source test fixture');
    }
    existing.get.mockImplementation((key: string) =>
      key === 'source'
        ? {
            properties: {
              ...baseSource.properties,
              contentHash: expectedHash,
            },
          }
        : undefined,
    );

    await service.ingest({
      organizationId: 'org_1',
      createdBy: 'user_1',
      title: 'Planning transcript',
      content,
      sourceType: 'meeting_transcript',
      idempotencyKey: 'same-request',
    });

    expect(embeddingService.embedBatch).not.toHaveBeenCalled();
    expect(graphDb.runWriteQuery).not.toHaveBeenCalled();
  });

  it('stores the exact source for lexical retrieval when embedding fails', async () => {
    const record = sourceRecord();
    const graphDb = {
      isAvailable: jest.fn().mockReturnValue(true),
      runQuery: jest.fn().mockResolvedValue({ records: [] }),
      runWriteQuery: jest.fn().mockResolvedValue({ records: [record] }),
    };
    const embeddingService = {
      isAvailable: jest.fn().mockReturnValue(true),
      embedBatch: jest.fn().mockRejectedValue(new Error('provider unavailable')),
    };
    const service = new CompanyBrainService(graphDb as never, embeddingService as never);

    await service.ingest({
      organizationId: 'org_1',
      createdBy: 'user_1',
      title: 'Planning transcript',
      content: 'Exact transcript content',
      sourceType: 'meeting_transcript',
    });

    expect(graphDb.runWriteQuery.mock.calls[0][1].chunks).toEqual([
      expect.objectContaining({
        content: 'Exact transcript content',
        embedding: null,
      }),
    ]);
  });

  it('falls back to lexical retrieval when vector search has no matches', async () => {
    const source = {
      properties: {
        id: 'brain_source_1',
        title: 'Planning transcript',
        sourceType: 'meeting_transcript',
      },
    };
    const chunk = {
      properties: {
        chunkIndex: 0,
        content: 'Launch is scheduled for Friday.',
      },
    };
    const graphDb = {
      isAvailable: jest.fn().mockReturnValue(true),
      runQuery: jest
        .fn()
        .mockResolvedValueOnce({ records: [] })
        .mockResolvedValueOnce({
          records: [
            {
              get: (key: string) =>
                key === 'source'
                  ? source
                  : key === 'chunk'
                    ? chunk
                    : key === 'score'
                      ? 1
                      : null,
            },
          ],
        }),
    };
    const embeddingService = {
      isAvailable: jest.fn().mockReturnValue(true),
      embed: jest.fn().mockResolvedValue([0.2, 0.3]),
    };
    const service = new CompanyBrainService(graphDb as never, embeddingService as never);

    const results = await service.search({
      organizationId: 'org_1',
      query: 'launch date',
    });

    expect(graphDb.runQuery).toHaveBeenCalledTimes(2);
    expect(graphDb.runQuery.mock.calls[1][1]).toMatchObject({
      orgId: 'org_1',
      tokens: ['launch', 'date'],
    });
    expect(results).toHaveLength(1);
  });
});
