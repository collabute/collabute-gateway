import neo4j from 'neo4j-driver';
import { FakeUserMemoryStore } from '../../../test/mocks/user-memory-store.fake';
import { parseCopyCliArgs } from './memgraph-memory-copy.cli';
import {
  READ_LEGACY_MEMORIES_CYPHER,
  copyMemgraphMemories,
  legacyDate,
  mapLegacyMemory,
  verifyMemgraphCopy,
  type GraphSessionLike,
  type LegacyMemoryRecord,
} from './memgraph-memory-copy';

const NOW = new Date('2026-10-29T12:00:00Z');

function node(id: string, overrides: Partial<LegacyMemoryRecord> = {}): LegacyMemoryRecord {
  return {
    id,
    userId: 'user_1',
    organizationId: 'org_1',
    type: 'fact',
    content: `Memory ${id}`,
    source: 'conversation',
    confidence: 0.8,
    conversationId: 'chat_1',
    createdAt: '2026-03-01T10:00:00.000000000Z',
    lastReferencedAt: '2026-04-01T10:00:00.000000000Z',
    expiresAt: null,
    ...overrides,
  };
}

/**
 * A Memgraph session over a fixed set of AgentMemory nodes. Answers the copy's
 * keyset-paginated read (`m.id > $after ORDER BY m.id LIMIT $limit`) the way
 * Memgraph would, and records each call.
 */
class FakeGraphSession implements GraphSessionLike {
  calls: Array<{ after: string; limit: number }> = [];

  constructor(public nodes: LegacyMemoryRecord[]) {}

  async run(cypher: string, params: Record<string, unknown> = {}) {
    expect(cypher).toBe(READ_LEGACY_MEMORIES_CYPHER);
    const after = String(params.after);
    const limit = (params.limit as { toNumber(): number }).toNumber();
    this.calls.push({ after, limit });
    const records = this.nodes
      .filter((n) => typeof n.id === 'string' && n.id > after)
      .sort((a, b) => String(a.id).localeCompare(String(b.id)))
      .slice(0, limit)
      .map((n) => ({ get: (key: string) => n[key as keyof LegacyMemoryRecord] }));
    return { records };
  }
}

describe('mapLegacyMemory', () => {
  it('maps type, source, confidence, dates and conversation id', () => {
    const result = mapLegacyMemory(
      node('mg_1', {
        type: 'preference',
        source: 'user_explicit',
        confidence: neo4j.int(1),
        content: '  Prefers tea over coffee. Every morning.  ',
        expiresAt: '2027-01-01T00:00:00Z',
      }),
      NOW,
    );

    expect(result).toEqual({
      kind: 'copy',
      row: expect.objectContaining({
        userId: 'user_1',
        organizationId: 'org_1',
        legacyMemgraphId: 'mg_1',
        type: 'preference',
        source: 'user_explicit',
        confidence: 1,
        body: 'Prefers tea over coffee. Every morning.',
        title: 'Prefers tea over coffee',
        conversationId: 'chat_1',
        createdAt: new Date('2026-03-01T10:00:00.000Z'),
        lastReferencedAt: new Date('2026-04-01T10:00:00.000Z'),
        expiresAt: new Date('2027-01-01T00:00:00.000Z'),
      }),
    });
  });

  it('falls back for unknown types and sources and clamps confidence', () => {
    const result = mapLegacyMemory(
      node('mg_1', { type: 'mystery', source: 'graph', confidence: 7, conversationId: null }),
      NOW,
    );
    expect(result).toMatchObject({
      kind: 'copy',
      row: { type: 'context', source: 'conversation', confidence: 1, conversationId: null },
    });
  });

  it('skips nodes without id or user, without content, or already expired', () => {
    expect(mapLegacyMemory(node('mg_1', { userId: null }), NOW)).toEqual({
      kind: 'skip',
      reason: 'invalid',
    });
    expect(mapLegacyMemory(node('mg_1', { content: '   ' }), NOW)).toEqual({
      kind: 'skip',
      reason: 'empty',
    });
    expect(mapLegacyMemory(node('mg_1', { expiresAt: '2026-01-01T00:00:00Z' }), NOW)).toEqual({
      kind: 'skip',
      reason: 'expired',
    });
  });

  it('reads Memgraph temporal values', () => {
    const zoned = new neo4j.types.DateTime(2026, 5, 6, 7, 8, 9, 123_000_000, 0);
    expect(legacyDate(zoned)).toEqual(new Date('2026-05-06T07:08:09.123Z'));
    const local = new neo4j.types.LocalDateTime(2026, 5, 6, 7, 8, 9, 0);
    expect(legacyDate(local)).toEqual(new Date('2026-05-06T07:08:09.000Z'));
    expect(legacyDate('2026-05-06T07:08:09.123456789+02:00[Europe/Berlin]')).toEqual(
      new Date('2026-05-06T05:08:09.123Z'),
    );
    expect(legacyDate('not a date')).toBeNull();
    expect(legacyDate(null)).toBeNull();
  });
});

describe('copyMemgraphMemories', () => {
  function fixture() {
    const session = new FakeGraphSession([
      node('mg_1', { type: 'preference' }),
      node('mg_2'),
      node('mg_3', { userId: 'user_2', content: 'Same leading words as another memory' }),
      node('mg_4', { userId: 'user_2', content: 'Same leading words as another memory, really' }),
      node('mg_5', { userId: 'deleted_user' }),
      node('mg_6', { expiresAt: '2020-01-01T00:00:00Z' }),
      node('mg_7', { content: '' }),
    ]);
    const target = new FakeUserMemoryStore(['user_1', 'user_2']);
    return { session, target };
  }

  it('copies every eligible memory keyed by its Memgraph id and prints counts', async () => {
    const { session, target } = fixture();

    const stats = await copyMemgraphMemories({ session, target, batchSize: 3, now: NOW });

    expect(stats).toEqual({
      dryRun: false,
      read: 7,
      usersWithMemories: 2,
      copied: 4,
      alreadyPresent: 0,
      skipped: { missingUser: 1, invalid: 0, empty: 1, expired: 1 },
      perType: { preference: 1, fact: 3 },
    });
    expect(session.calls).toEqual([
      { after: '', limit: 3 },
      { after: 'mg_3', limit: 3 },
      { after: 'mg_6', limit: 3 },
    ]);
    expect(target.rows.map((row) => [row.legacyMemgraphId, row.userId, row.name])).toEqual([
      ['mg_1', 'user_1', 'memory-mg-1'],
      ['mg_2', 'user_1', 'memory-mg-2'],
      ['mg_3', 'user_2', 'same-leading-words-as-another-memory'],
      ['mg_4', 'user_2', 'same-leading-words-as-another-memory-really'],
    ]);
    expect(target.forUser('deleted_user')).toHaveLength(0);
  });

  it('is idempotent: a second run copies nothing new', async () => {
    const { session, target } = fixture();
    await copyMemgraphMemories({ session, target, now: NOW });

    const again = await copyMemgraphMemories({ session, target, now: NOW });

    expect(again).toMatchObject({ copied: 0, alreadyPresent: 4, usersWithMemories: 2 });
    expect(target.rows).toHaveLength(4);
  });

  it('copies only what is missing after new memories appear in Memgraph', async () => {
    const { session, target } = fixture();
    await copyMemgraphMemories({ session, target, now: NOW });
    session.nodes.push(node('mg_8', { content: 'Memory mg_1' }));

    const again = await copyMemgraphMemories({ session, target, now: NOW });

    expect(again).toMatchObject({ copied: 1, alreadyPresent: 4 });
    // Not merged with its near-identical twin, so verify can compare counts.
    expect(target.forUser('user_1').map((row) => row.name)).toEqual([
      'memory-mg-1',
      'memory-mg-2',
      'memory-mg-1-2',
    ]);
  });

  it('writes nothing in a dry run', async () => {
    const { session, target } = fixture();

    const stats = await copyMemgraphMemories({ session, target, dryRun: true, now: NOW });

    expect(stats).toMatchObject({
      dryRun: true,
      copied: 4,
      alreadyPresent: 0,
      usersWithMemories: 2,
    });
    expect(target.rows).toHaveLength(0);
    expect(target.lockedUsers).toHaveLength(0);
  });
});

describe('verifyMemgraphCopy', () => {
  it('passes when every user has the same number of memories in both stores', async () => {
    const session = new FakeGraphSession([node('mg_1'), node('mg_2', { userId: 'user_2' })]);
    const target = new FakeUserMemoryStore(['user_1', 'user_2']);
    await copyMemgraphMemories({ session, target, now: NOW });

    const result = await verifyMemgraphCopy({ session, target, now: NOW });

    expect(result).toEqual({
      users: 2,
      memgraphTotal: 2,
      postgresTotal: 2,
      mismatches: [],
      skipped: { missingUser: 0, invalid: 0, empty: 0, expired: 0 },
    });
  });

  it('reports users whose counts differ', async () => {
    const session = new FakeGraphSession([
      node('mg_1'),
      node('mg_2'),
      node('mg_3', { userId: 'user_2' }),
    ]);
    const target = new FakeUserMemoryStore(['user_1', 'user_2']);
    await copyMemgraphMemories({ session, target, now: NOW });
    session.nodes.push(node('mg_4', { userId: 'user_2' }));
    await target.deleteByName('user_1', 'memory-mg-1');

    const result = await verifyMemgraphCopy({ session, target, now: NOW });

    expect(result.mismatches).toEqual([
      { userId: 'user_1', memgraph: 2, postgres: 1 },
      { userId: 'user_2', memgraph: 2, postgres: 1 },
    ]);
  });

  it('ignores memories of deleted users and memories written outside the copy', async () => {
    const session = new FakeGraphSession([node('mg_1'), node('mg_2', { userId: 'gone' })]);
    const target = new FakeUserMemoryStore(['user_1']);
    await copyMemgraphMemories({ session, target, now: NOW });
    await target.insert({
      userId: 'user_1',
      name: 'written-by-flow',
      title: 'Written by Flow',
      description: 'Not from Memgraph',
      type: 'fact',
      body: 'Not from Memgraph',
      source: 'user_explicit',
      contentFingerprint: 'fp',
    });

    const result = await verifyMemgraphCopy({ session, target, now: NOW });

    expect(result).toMatchObject({ users: 1, mismatches: [], skipped: { missingUser: 1 } });
  });
});

describe('copy CLI arguments', () => {
  it('parses modes and batch size', () => {
    expect(parseCopyCliArgs([])).toEqual({ mode: 'copy', batchSize: 500 });
    expect(parseCopyCliArgs(['--dry-run', '--batch-size=50'])).toEqual({
      mode: 'dry-run',
      batchSize: 50,
    });
    expect(parseCopyCliArgs(['--dry-run', '--verify'])).toEqual({ mode: 'verify', batchSize: 500 });
    expect(parseCopyCliArgs(['--verify', '--dry-run'])).toEqual({ mode: 'verify', batchSize: 500 });
    expect(() => parseCopyCliArgs(['--batch-size=0'])).toThrow('Invalid --batch-size=0');
    expect(() => parseCopyCliArgs(['--force'])).toThrow('Unknown argument --force');
  });
});
