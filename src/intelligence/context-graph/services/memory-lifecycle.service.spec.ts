import neo4j from 'neo4j-driver';
import { MemoryLifecycleService } from './memory-lifecycle.service';

// The real module pulls in ESM-only AI SDK packages that Jest cannot load.
jest.mock('./embedding.service', () => ({ EmbeddingService: class {} }));

describe('MemoryLifecycleService', () => {
  it('passes the embedding refresh LIMIT as a Bolt integer', async () => {
    // Memgraph rejects a float LIMIT ("must be an integer"); JS numbers are sent as floats.
    const runQuery = jest.fn().mockResolvedValue({ records: [] });
    const service = new MemoryLifecycleService(
      { isAvailable: () => true, runQuery } as never,
      { isAvailable: () => true } as never,
    );

    await service.refreshEmbeddingsForChangedNodes();

    const params = runQuery.mock.calls[0][1] as { limit: unknown };
    expect(neo4j.isInt(params.limit)).toBe(true);
  });
});
