import {
  SEMANTIC_SIMILARITY_FLOOR,
  SEMANTIC_SIMILARITY_STRONG,
  buildMemoryIndex,
  rankMemories,
  semanticStrength,
  type RankableMemory,
} from './user-memory.ranking';

const NOW = new Date('2026-10-29T12:00:00Z');
const daysAgo = (days: number) => new Date(NOW.getTime() - days * 24 * 60 * 60 * 1000);

function memory(overrides: Partial<RankableMemory> & { id: string }): RankableMemory {
  return {
    type: 'fact',
    confidence: 0.8,
    lastReferencedAt: daysAgo(1),
    keywordRank: 0,
    ...overrides,
  };
}

describe('rankMemories by meaning', () => {
  const strongest = memory({
    id: 'pref',
    type: 'preference',
    confidence: 1,
    lastReferencedAt: NOW,
  });

  it('puts a strong meaning match above otherwise stronger memories', () => {
    const ranked = rankMemories(
      [
        strongest,
        memory({
          id: 'meaning',
          type: 'context',
          confidence: 0,
          lastReferencedAt: daysAgo(365),
          semanticSimilarity: SEMANTIC_SIMILARITY_STRONG,
        }),
      ],
      NOW,
    );
    expect(ranked.map((row) => row.id)).toEqual(['meaning', 'pref']);
  });

  it('ignores similarity below the floor, so small talk ranks as without it', () => {
    const rows = [
      strongest,
      memory({ id: 'other', type: 'context', semanticSimilarity: SEMANTIC_SIMILARITY_FLOOR }),
    ];
    const plain = rows.map(({ semanticSimilarity: _ignored, ...row }) => row);
    expect(rankMemories(rows, NOW).map((row) => row.score)).toEqual(
      rankMemories(plain, NOW).map((row) => row.score),
    );
  });

  it('scores a memory without an embedding exactly as by keywords alone', () => {
    const row = memory({ id: 'a', keywordRank: 0.1 });
    const [withNull] = rankMemories([{ ...row, semanticSimilarity: null }], NOW);
    const [without] = rankMemories([row], NOW);
    expect(withNull.score).toBe(without.score);
  });

  it('adds meaning to a keyword match, so the closer one wins', () => {
    const ranked = rankMemories(
      [
        memory({ id: 'keyword', keywordRank: 0.1 }),
        memory({ id: 'both', keywordRank: 0.1, semanticSimilarity: 0.5 }),
      ],
      NOW,
    );
    expect(ranked.map((row) => row.id)).toEqual(['both', 'keyword']);
  });

  it('maps similarity linearly between the floor and a strong match', () => {
    expect(semanticStrength(undefined)).toBe(0);
    expect(semanticStrength(Number.NaN)).toBe(0);
    expect(semanticStrength(SEMANTIC_SIMILARITY_FLOOR - 0.1)).toBe(0);
    expect(
      semanticStrength((SEMANTIC_SIMILARITY_FLOOR + SEMANTIC_SIMILARITY_STRONG) / 2),
    ).toBeCloseTo(0.5);
    expect(semanticStrength(0.99)).toBe(1);
  });
});

describe('rankMemories', () => {
  it('puts a keyword match above otherwise stronger memories', () => {
    const ranked = rankMemories(
      [
        memory({ id: 'pref', type: 'preference', confidence: 1, lastReferencedAt: NOW }),
        memory({
          id: 'match',
          type: 'context',
          confidence: 0.3,
          lastReferencedAt: daysAgo(90),
          keywordRank: 0.05,
        }),
      ],
      NOW,
    );
    expect(ranked.map((row) => row.id)).toEqual(['match', 'pref']);
  });

  it('blends type, recency of use and confidence without a query', () => {
    const ranked = rankMemories(
      [
        memory({ id: 'context', type: 'context' }),
        memory({ id: 'preference', type: 'preference' }),
        memory({ id: 'old-decision', type: 'decision', lastReferencedAt: daysAgo(120) }),
        memory({ id: 'decision', type: 'decision' }),
        memory({ id: 'decision-low', type: 'decision', confidence: 0.1 }),
      ],
      NOW,
    );
    expect(ranked.map((row) => row.id)).toEqual([
      'preference',
      'decision',
      'context',
      'decision-low',
      'old-decision',
    ]);
  });

  it('ranks stronger keyword matches higher', () => {
    const ranked = rankMemories(
      [memory({ id: 'weak', keywordRank: 0.01 }), memory({ id: 'strong', keywordRank: 0.09 })],
      NOW,
    );
    expect(ranked[0].id).toBe('strong');
  });
});

describe('buildMemoryIndex', () => {
  const entry = (i: number, description = `description ${i}`) => ({
    name: `memory-${i}`,
    description,
    type: 'fact',
  });

  it('renders one line per memory', () => {
    const index = buildMemoryIndex([
      entry(1),
      { name: 'likes-tea', description: 'Tea, not coffee', type: 'preference' },
    ]);
    expect(index.text).toBe(
      '- memory-1 (fact): description 1\n- likes-tea (preference): Tea, not coffee',
    );
    expect(index).toMatchObject({ total: 2, truncated: false });
  });

  it('caps the index at 200 entries', () => {
    const index = buildMemoryIndex(Array.from({ length: 450 }, (_, i) => entry(i)));
    expect(index.entries).toHaveLength(200);
    expect(index).toMatchObject({ total: 450, truncated: true });
  });

  it('caps the index at 25 KB of text, keeping the first entries', () => {
    const index = buildMemoryIndex(
      Array.from({ length: 200 }, (_, i) => entry(i, 'x'.repeat(230))),
    );
    expect(Buffer.byteLength(index.text, 'utf8')).toBeLessThanOrEqual(25_000);
    expect(index.entries.length).toBeLessThan(200);
    expect(index.entries[0].name).toBe('memory-0');
    expect(index.truncated).toBe(true);
  });
});
