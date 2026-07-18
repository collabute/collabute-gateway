import type { ConfigService } from '@/core/config/config.service';
import { GraphDbService } from './graph-db.service';

describe('GraphDbService vector search queries', () => {
  it('adds a WITH boundary after a procedure YIELD so Memgraph accepts filtering', () => {
    const service = new GraphDbService({ get: jest.fn() } as unknown as ConfigService);

    expect(service.vectorSearchClause('meeting_embedding', 'meeting', 'score')).toBe(
      "CALL vector_search.search('meeting_embedding', $k, $embedding)\n" +
        '      YIELD node AS meeting, similarity AS score\n' +
        '      WITH *',
    );
  });
});
