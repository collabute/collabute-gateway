import { buildMemoryIndex, rankMemories, type RankableMemory } from './user-memory.ranking';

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
