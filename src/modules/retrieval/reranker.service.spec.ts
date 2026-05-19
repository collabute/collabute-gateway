import { RerankerService } from './reranker.service';

describe('RerankerService', () => {
  const service = new RerankerService();

  it('ranks higher semantic score first when other factors are equal', () => {
    const ranked = service.rank([
      {
        id: 'a',
        type: 'decision',
        title: 'A',
        source: 'graph_memory',
        semanticScore: 0.9,
      },
      {
        id: 'b',
        type: 'decision',
        title: 'B',
        source: 'graph_memory',
        semanticScore: 0.4,
      },
    ]);

    expect(ranked[0]?.id).toBe('a');
  });

  it('keeps legacy neo4j_memory source confidence compatible', () => {
    const ranked = service.rank([
      {
        id: 'legacy',
        type: 'decision',
        title: 'Legacy',
        source: 'neo4j_memory',
        semanticScore: 0.7,
      },
    ]);

    expect(ranked[0]?.metadata?.rerankedScore).toBeGreaterThan(0);
  });

  it('keeps scores bounded in [0,1]', () => {
    const ranked = service.rank([
      {
        id: 'x',
        type: 'topic',
        title: 'X',
        source: 'feedback_store',
        semanticScore: 10,
        sourceConfidence: 10,
      },
    ]);

    const score = ranked[0]?.metadata?.rerankedScore as number;
    expect(score).toBeGreaterThanOrEqual(0);
    expect(score).toBeLessThanOrEqual(1);
  });
});
