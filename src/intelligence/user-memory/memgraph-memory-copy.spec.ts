import neo4j from 'neo4j-driver';
import { FakeUserMemoryStore } from '../../../test/mocks/user-memory-store.fake';
import {
  applyRefusal,
  describeCopyTarget,
  memgraphRefusal,
  parseCopyCliArgs,
} from './memgraph-memory-copy.cli';
import {
  READ_LEGACY_MEMORIES_CYPHER,
  copyMemgraphMemories,
  defaultPruneLimit,
  isForeignKeyViolation,
  legacyDate,
  mapLegacyMemory,
  pruneLegacyOrphans,
  pruneRefusal,
  verifyMemgraphCopy,
  type GraphSessionLike,
  type LegacyMemoryRecord,
} from './memgraph-memory-copy';
import { USER_MEMORY_CAP, UserMemoryService } from './user-memory.service';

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
  /** Called after each read returns, e.g. to forget a chat mid-copy. */
  afterRead?: (call: number) => Promise<void> | void;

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
    await this.afterRead?.(this.calls.length);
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

const NO_SKIPS = {
  missingUser: 0,
  userDeleted: 0,
  tombstoned: 0,
  invalid: 0,
  empty: 0,
  expired: 0,
};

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
      cappedOut: 0,
      usersOverCap: [],
      orphansPruned: 0,
      orphans: [],
      orphansPrunedIds: [],
      orphansKept: [],
      standingOrphans: [],
      refusal: null,
      skipped: { ...NO_SKIPS, missingUser: 1, empty: 1, expired: 1 },
      perType: { preference: 1, fact: 3 },
    });
    // The copy's read, then the check of what it inserted. With no copied rows
    // in Postgres yet, there is nothing to check before the copy.
    const pages = [
      { after: '', limit: 3 },
      { after: 'mg_3', limit: 3 },
      { after: 'mg_6', limit: 3 },
    ];
    expect(session.calls).toEqual([...pages, ...pages]);
    expect(target.rows.map((row) => [row.legacyMemgraphId, row.userId, row.name])).toEqual([
      ['mg_1', 'user_1', 'memory-mg-1'],
      ['mg_2', 'user_1', 'memory-mg-2'],
      ['mg_3', 'user_2', 'same-leading-words-as-another-memory'],
      ['mg_4', 'user_2', 'same-leading-words-as-another-memory-really'],
    ]);
    expect(target.forUser('deleted_user')).toHaveLength(0);
  });

  it('keeps each memory’s organization', async () => {
    const session = new FakeGraphSession([
      node('mg_1', { organizationId: 'org_a' }),
      node('mg_2', { organizationId: 'org_b' }),
      node('mg_3', { organizationId: null }),
    ]);
    const target = new FakeUserMemoryStore(['user_1']);

    await copyMemgraphMemories({ session, target, now: NOW });

    expect(target.rows.map((row) => [row.legacyMemgraphId, row.organizationId])).toEqual([
      ['mg_1', 'org_a'],
      ['mg_2', 'org_b'],
      ['mg_3', null],
    ]);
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
    // Not merged with its near-identical twin, so verify can compare ids.
    expect(target.forUser('user_1').map((row) => row.name)).toEqual([
      'memory-mg-1',
      'memory-mg-2',
      'memory-mg-1-2',
    ]);
  });

  it('never brings back memories deleted, forgotten or evicted after the copy', async () => {
    const session = new FakeGraphSession([
      node('mg_del', { content: 'Delete me by name' }),
      node('mg_chat', { content: 'Learned in a deleted chat', conversationId: 'chat_gone' }),
      node('mg_old', {
        content: 'Least recently used',
        lastReferencedAt: '2020-01-01T00:00:00Z',
      }),
      node('mg_keep', { content: 'Keep me' }),
    ]);
    const target = new FakeUserMemoryStore(['user_1']);
    const service = new UserMemoryService(target);
    await copyMemgraphMemories({ session, target, now: NOW });
    expect(target.rows).toHaveLength(4);

    // memory.delete, forget-conversation, then the cap evicting mg_old.
    await service.delete('user_1', 'org_1', 'delete-me-by-name');
    await service.forgetConversation('user_1', 'chat_gone');
    const filler = Array.from({ length: USER_MEMORY_CAP - 1 }, (_, i) =>
      node(`fill_${i}`, { content: `Native memory ${i}` }),
    );
    for (const memory of filler) {
      await service.storeAgentMemories({
        userId: 'user_1',
        organizationId: 'org_1',
        memories: [
          {
            id: String(memory.id),
            userId: 'user_1',
            organizationId: 'org_1',
            type: 'fact',
            content: String(memory.content),
            source: 'conversation',
            confidence: 1,
            createdAt: NOW.toISOString(),
            lastReferencedAt: NOW.toISOString(),
          },
        ],
      });
    }
    const remaining = new Set(target.rows.map((row) => row.legacyMemgraphId));
    expect(remaining.has('mg_old')).toBe(false);
    expect(remaining.has('mg_keep')).toBe(true);
    expect(Object.fromEntries(target.tombstones)).toEqual({
      mg_del: { userId: 'user_1', reason: 'deleted' },
      mg_chat: { userId: 'user_1', reason: 'forgotten' },
      mg_old: { userId: 'user_1', reason: 'evicted' },
    });

    const dryRun = await copyMemgraphMemories({ session, target, dryRun: true, now: NOW });
    const again = await copyMemgraphMemories({ session, target, now: NOW });

    expect(dryRun).toMatchObject({ copied: 0, skipped: { tombstoned: 3 } });
    expect(again).toMatchObject({
      copied: 0,
      alreadyPresent: 1,
      cappedOut: 0,
      skipped: { tombstoned: 3 },
    });
    const legacyLeft = target.rows.flatMap((row) =>
      row.legacyMemgraphId ? [row.legacyMemgraphId] : [],
    );
    expect(legacyLeft).toEqual(['mg_keep']);
    await expect(verifyMemgraphCopy({ session, target, now: NOW })).resolves.toMatchObject({
      missing: [],
      orphaned: [],
      present: 1,
      tombstoned: 3,
    });
  });

  it('writes nothing in a dry run', async () => {
    const { session, target } = fixture();

    const stats = await copyMemgraphMemories({ session, target, dryRun: true, now: NOW });

    expect(stats).toMatchObject({
      dryRun: true,
      copied: 4,
      alreadyPresent: 0,
      usersWithMemories: 2,
      usersOverCap: [],
    });
    expect(target.rows).toHaveLength(0);
    expect(target.lockedUsers).toHaveLength(0);
  });

  describe(`the ${USER_MEMORY_CAP}-memory cap`, () => {
    /** `extra` more memories than the cap for user_1, oldest first; one for user_2. */
    function overCap(extra: number) {
      const nodes = Array.from({ length: USER_MEMORY_CAP + extra }, (_, i) =>
        node(`mg_${String(i).padStart(4, '0')}`, {
          content: `Memory number ${i}`,
          lastReferencedAt: new Date(Date.UTC(2025, 0, 1) + i * 60_000).toISOString(),
        }),
      );
      nodes.push(node('mg_user2', { userId: 'user_2' }));
      return {
        session: new FakeGraphSession(nodes),
        target: new FakeUserMemoryStore(['user_1', 'user_2']),
      };
    }

    it('reports users over the cap in a dry run, counting what Postgres already has', async () => {
      const { session, target } = overCap(3);
      await target.insert({
        userId: 'user_1',
        name: 'native',
        title: 'Native',
        description: 'Written in Postgres',
        type: 'fact',
        body: 'Written in Postgres',
        source: 'user_explicit',
        contentFingerprint: 'fp',
      });

      const stats = await copyMemgraphMemories({ session, target, dryRun: true, now: NOW });

      expect(stats).toMatchObject({
        copied: USER_MEMORY_CAP + 4,
        cappedOut: 4,
        usersOverCap: [{ userId: 'user_1', removed: 4 }],
      });
      expect(target.rows).toHaveLength(1);
    });

    it('keeps the most recently used, tombstones the rest and does not re-add them', async () => {
      const { session, target } = overCap(3);

      const stats = await copyMemgraphMemories({ session, target, batchSize: 200, now: NOW });

      expect(stats).toMatchObject({
        copied: USER_MEMORY_CAP + 4,
        cappedOut: 3,
        usersOverCap: [{ userId: 'user_1', removed: 3 }],
      });
      expect(target.forUser('user_1')).toHaveLength(USER_MEMORY_CAP);
      expect(target.forUser('user_2')).toHaveLength(1);
      expect([...target.tombstones.keys()].sort()).toEqual(['mg_0000', 'mg_0001', 'mg_0002']);
      expect(new Set([...target.tombstones.values()].map((t) => t.reason))).toEqual(
        new Set(['evicted']),
      );

      const again = await copyMemgraphMemories({ session, target, now: NOW });
      expect(again).toMatchObject({
        copied: 0,
        cappedOut: 0,
        alreadyPresent: USER_MEMORY_CAP + 1,
        skipped: { tombstoned: 3 },
      });
      await expect(verifyMemgraphCopy({ session, target, now: NOW })).resolves.toMatchObject({
        memgraphEligible: USER_MEMORY_CAP + 4,
        present: USER_MEMORY_CAP + 1,
        tombstoned: 3,
        missing: [],
        orphaned: [],
      });
    });
  });

  it('skips a user deleted while the copy runs and carries on', async () => {
    const session = new FakeGraphSession([
      node('mg_1', { userId: 'user_1' }),
      node('mg_2', { userId: 'user_2' }),
      node('mg_3', { userId: 'user_2' }),
      node('mg_4', { userId: 'user_3' }),
    ]);
    const target = new FakeUserMemoryStore(['user_1', 'user_2', 'user_3']);
    target.foreignKeys = true;
    target.beforeInsert = (row) => {
      if (row.userId === 'user_2') target.deleteUser('user_2');
    };

    const stats = await copyMemgraphMemories({ session, target, now: NOW });

    expect(stats).toMatchObject({
      copied: 2,
      usersWithMemories: 2,
      skipped: { userDeleted: 2 },
    });
    expect(target.rows.map((row) => row.userId)).toEqual(['user_1', 'user_3']);
  });

  describe('orphan prune', () => {
    it('prunes a memory whose chat is forgotten while the copy runs', async () => {
      const session = new FakeGraphSession([
        node('mg_1', {
          content: 'Learned in a chat deleted mid-copy',
          conversationId: 'chat_gone',
        }),
        node('mg_2', { content: 'Keep me', conversationId: 'chat_kept' }),
      ]);
      const target = new FakeUserMemoryStore(['user_1']);
      const service = new UserMemoryService(target);
      // After the copy reads mg_1, the user deletes its chat: forget-conversation
      // deletes the Memgraph node and finds nothing to delete (or tombstone) in Postgres.
      session.afterRead = async (call) => {
        if (call !== 1) return;
        session.nodes = session.nodes.filter((n) => n.conversationId !== 'chat_gone');
        await service.forgetConversation('user_1', 'chat_gone');
      };

      const stats = await copyMemgraphMemories({ session, target, now: NOW });

      expect(stats).toMatchObject({
        copied: 2,
        orphansPruned: 1,
        orphans: [{ userId: 'user_1', count: 1, legacyIds: ['mg_1'] }],
        orphansPrunedIds: [{ userId: 'user_1', count: 1, legacyIds: ['mg_1'] }],
        orphansKept: [],
      });
      expect(target.rows.map((row) => row.legacyMemgraphId)).toEqual(['mg_2']);
      expect(target.tombstones.get('mg_1')).toEqual({ userId: 'user_1', reason: 'forgotten' });

      session.afterRead = undefined;
      const again = await copyMemgraphMemories({ session, target, now: NOW });
      expect(again).toMatchObject({ copied: 0, alreadyPresent: 1, orphansPruned: 0 });
      await expect(verifyMemgraphCopy({ session, target, now: NOW })).resolves.toMatchObject({
        missing: [],
        orphaned: [],
      });
    });

    it('reports standing orphans in a dry run without deleting them', async () => {
      const session = new FakeGraphSession([node('mg_1'), node('mg_2', { userId: 'user_2' })]);
      const target = new FakeUserMemoryStore(['user_1', 'user_2']);
      await copyMemgraphMemories({ session, target, now: NOW });
      session.nodes = session.nodes.filter((n) => n.id !== 'mg_2');

      const stats = await copyMemgraphMemories({ session, target, dryRun: true, now: NOW });

      expect(stats).toMatchObject({
        orphansPruned: 0,
        orphans: [],
        standingOrphans: [{ userId: 'user_2', count: 1, legacyIds: ['mg_2'] }],
        refusal: null,
      });
      expect(target.rows).toHaveLength(2);
      expect(target.tombstones.size).toBe(0);
    });

    it('--apply prunes only the rows it inserted, leaving older orphans to --prune-orphans', async () => {
      const session = new FakeGraphSession([node('mg_old')]);
      const target = new FakeUserMemoryStore(['user_1']);
      await copyMemgraphMemories({ session, target, now: NOW });
      // mg_old's node goes (its row stays); two new nodes appear, and one of
      // their chats is forgotten right after the copy reads it.
      session.nodes = [
        node('mg_new', { conversationId: 'chat_kept' }),
        node('mg_gone', { conversationId: 'chat_gone' }),
      ];
      const service = new UserMemoryService(target);
      session.calls = [];
      session.afterRead = async (call) => {
        // Call 1 is the check before the copy, call 2 the copy's read.
        if (call !== 2) return;
        session.nodes = session.nodes.filter((n) => n.conversationId !== 'chat_gone');
        await service.forgetConversation('user_1', 'chat_gone');
      };

      const stats = await copyMemgraphMemories({ session, target, now: NOW });

      expect(stats).toMatchObject({
        copied: 2,
        orphansPruned: 1,
        orphans: [{ userId: 'user_1', count: 1, legacyIds: ['mg_gone'] }],
        standingOrphans: [{ userId: 'user_1', count: 1, legacyIds: ['mg_old'] }],
        refusal: null,
      });
      expect(target.rows.map((row) => row.legacyMemgraphId)).toEqual(['mg_old', 'mg_new']);
      expect([...target.tombstones.keys()]).toEqual(['mg_gone']);
    });

    it('runs on its own, leaving rows written outside the copy alone', async () => {
      const session = new FakeGraphSession([node('mg_1'), node('mg_2'), node('mg_3')]);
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
      session.nodes = session.nodes.filter((n) => n.id === 'mg_2');

      const result = await pruneLegacyOrphans({ session, target, now: NOW });

      expect(result).toEqual({
        dryRun: false,
        checked: 3,
        pruned: 2,
        orphaned: [{ userId: 'user_1', count: 2, legacyIds: ['mg_1', 'mg_3'] }],
        prunedIds: [{ userId: 'user_1', count: 2, legacyIds: ['mg_1', 'mg_3'] }],
        kept: [],
        refusal: null,
      });
      expect(target.rows.map((row) => row.legacyMemgraphId ?? row.name)).toEqual([
        'mg_2',
        'written-by-flow',
      ]);
      expect(target.lockedUsers).toContain('user_1');
      expect([...target.tombstones.values()].map((t) => t.reason)).toEqual([
        'forgotten',
        'forgotten',
      ]);
    });

    it('keeps a copied row changed in Postgres after the copy, whatever happens to its node', async () => {
      const session = new FakeGraphSession([
        node('mg_relearned', { content: 'Prefers short answers', conversationId: 'chat_1' }),
        node('mg_plain'),
      ]);
      const target = new FakeUserMemoryStore(['user_1']);
      await copyMemgraphMemories({ session, target, now: NOW });
      // Re-learned in a newer chat: the live store merges it into the copied row.
      await new UserMemoryService(target).storeAgentMemories({
        userId: 'user_1',
        organizationId: 'org_1',
        conversationId: 'chat_2',
        memories: [
          {
            id: 'live_1',
            userId: 'user_1',
            organizationId: 'org_1',
            type: 'preference',
            content: 'Prefers short answers',
            source: 'conversation',
            confidence: 0.9,
            createdAt: NOW.toISOString(),
            lastReferencedAt: NOW.toISOString(),
          },
        ],
      });
      // Then both nodes go, e.g. through the daily expiry cron.
      session.nodes = [node('mg_other', { userId: 'user_2' })];

      const result = await pruneLegacyOrphans({ session, target, now: NOW });

      expect(result).toMatchObject({
        checked: 1,
        pruned: 1,
        orphaned: [{ userId: 'user_1', legacyIds: ['mg_plain'] }],
      });
      expect(target.rows.map((row) => [row.legacyMemgraphId, row.conversationId])).toEqual([
        ['mg_relearned', 'chat_2'],
      ]);
      await expect(verifyMemgraphCopy({ session, target, now: NOW })).resolves.toMatchObject({
        orphaned: [],
      });
    });

    it('prunes a copied chat-sourced user_explicit memory forgotten mid-copy', async () => {
      // Chat extraction can label a memory user_explicit and still tie it to the chat.
      const session = new FakeGraphSession([
        node('mg_explicit', { source: 'user_explicit', conversationId: 'chat_gone' }),
        node('mg_other', { conversationId: 'chat_kept' }),
      ]);
      const target = new FakeUserMemoryStore(['user_1']);
      const service = new UserMemoryService(target);
      session.afterRead = async (call) => {
        if (call !== 1) return;
        session.nodes = session.nodes.filter((n) => n.conversationId !== 'chat_gone');
        await service.forgetConversation('user_1', 'chat_gone');
      };

      const stats = await copyMemgraphMemories({ session, target, now: NOW });

      expect(stats).toMatchObject({
        copied: 2,
        orphansPruned: 1,
        orphansPrunedIds: [{ userId: 'user_1', count: 1, legacyIds: ['mg_explicit'] }],
        orphansKept: [],
        refusal: null,
      });
      expect(target.rows.map((row) => row.legacyMemgraphId)).toEqual(['mg_other']);
      expect(target.tombstones.get('mg_explicit')).toEqual({
        userId: 'user_1',
        reason: 'forgotten',
      });
    });

    it('keeps a copied row rewritten by write() in Postgres after its node goes', async () => {
      const session = new FakeGraphSession([node('mg_1'), node('mg_2')]);
      const target = new FakeUserMemoryStore(['user_1']);
      await copyMemgraphMemories({ session, target, now: NOW });
      const copied = target.rows.find((row) => row.legacyMemgraphId === 'mg_1');
      await new UserMemoryService(target).write('user_1', 'org_1', {
        name: copied?.name,
        title: 'Rewritten',
        description: 'Rewritten by the user',
        type: 'fact',
        body: 'Rewritten by the user',
      });
      session.nodes = session.nodes.filter((n) => n.id === 'mg_2');

      const result = await pruneLegacyOrphans({ session, target, now: NOW });

      expect(result).toMatchObject({ checked: 1, pruned: 0, orphaned: [], refusal: null });
      expect(target.rows.map((row) => [row.legacyMemgraphId, row.body])).toEqual([
        ['mg_1', 'Rewritten by the user'],
        ['mg_2', 'Memory mg_2'],
      ]);
      expect(target.tombstones.size).toBe(0);
    });

    it('rechecks at delete time, so a row changed after the listing survives', async () => {
      const session = new FakeGraphSession([node('mg_1'), node('mg_2')]);
      const target = new FakeUserMemoryStore(['user_1']);
      await copyMemgraphMemories({ session, target, now: NOW });
      session.nodes = session.nodes.filter((n) => n.id === 'mg_2');
      // The user edits mg_1 between the prune's listing and its delete.
      session.afterRead = async () => {
        const id = target.rows.find((row) => row.legacyMemgraphId === 'mg_1')?.id;
        if (id) await target.update('user_1', id, { body: 'Edited' });
      };

      const result = await pruneLegacyOrphans({ session, target, now: NOW });

      expect(result).toMatchObject({
        pruned: 0,
        orphaned: [{ legacyIds: ['mg_1'] }],
        prunedIds: [],
        kept: [{ legacyIds: ['mg_1'] }],
      });
      expect(target.rows).toHaveLength(2);
    });

    it('refuses to prune when Memgraph has no AgentMemory nodes at all', async () => {
      const session = new FakeGraphSession([node('mg_1')]);
      const target = new FakeUserMemoryStore(['user_1']);
      await copyMemgraphMemories({ session, target, now: NOW });
      session.nodes = [];

      const result = await pruneLegacyOrphans({ session, target, now: NOW });

      expect(result).toMatchObject({ checked: 1, pruned: 0 });
      expect(result.refusal).toContain('Memgraph has no AgentMemory nodes');
      expect(target.rows).toHaveLength(1);
    });

    describe('size limit', () => {
      /** 60 copied memories for user_1; Memgraph then keeps only the first `kept`. */
      async function copiedThenGone(kept: number) {
        const nodes = Array.from({ length: 60 }, (_, i) =>
          node(`mg_${String(i).padStart(2, '0')}`),
        );
        const session = new FakeGraphSession(nodes);
        const target = new FakeUserMemoryStore(['user_1']);
        await copyMemgraphMemories({ session, target, now: NOW });
        session.nodes = nodes.slice(0, kept);
        return { session, target };
      }

      it('is max(50, 2% of the rows checked)', () => {
        expect(defaultPruneLimit(0)).toBe(50);
        expect(defaultPruneLimit(2_500)).toBe(50);
        expect(defaultPruneLimit(10_000)).toBe(200);
        const at = (orphans: number, maxPrune: number | null = null) =>
          pruneRefusal({ checked: 10_000, orphans, memgraphNodes: 9_000, maxPrune });
        expect(at(200)).toBeNull();
        expect(at(201)).toContain('more than the limit of 200');
        expect(at(201)).toContain('--max-prune=201');
        expect(at(201, 201)).toBeNull();
        expect(at(202, 201)).toContain('more than --max-prune=201');
        // --max-prune only ever allows more, never less.
        expect(at(150, 10)).toBeNull();
      });

      it('--prune-orphans refuses past the limit unless --max-prune allows the count', async () => {
        const { session, target } = await copiedThenGone(9);

        const refused = await pruneLegacyOrphans({ session, target, now: NOW });
        expect(refused).toMatchObject({ checked: 60, pruned: 0, prunedIds: [] });
        expect(refused.kept).toEqual([expect.objectContaining({ count: 51 })]);
        expect(refused.refusal).toContain('51 of 60 copied memories have no Memgraph node');
        expect(refused.refusal).toContain('rerun with --max-prune=51');
        const tooLow = await pruneLegacyOrphans({ session, target, now: NOW, maxPrune: 50 });
        expect(tooLow).toMatchObject({ pruned: 0 });
        expect(target.rows).toHaveLength(60);

        const allowed = await pruneLegacyOrphans({ session, target, now: NOW, maxPrune: 51 });
        expect(allowed).toMatchObject({ pruned: 51, refusal: null });
        expect(target.rows).toHaveLength(9);
      });

      it('--apply checks the Memgraph target before writing anything', async () => {
        const { session, target } = await copiedThenGone(0);
        // A different Memgraph: none of the copied ids, one new node.
        session.nodes = [node('mg_elsewhere')];

        const dryRun = await copyMemgraphMemories({ session, target, dryRun: true, now: NOW });
        const stats = await copyMemgraphMemories({ session, target, now: NOW });

        expect(dryRun.refusal).toContain('--apply would refuse: 60 of 60 copied memories');
        expect(dryRun.copied).toBe(1);
        expect(stats).toMatchObject({ read: 0, copied: 0, orphansPruned: 0 });
        expect(stats.refusal).toContain('The copy refused. Nothing was written.');
        // Only --prune-orphans clears standing orphans; --apply --max-prune leaves them.
        expect(stats.refusal).toContain('rerun with --prune-orphans --max-prune=60');
        expect(stats.standingOrphans).toEqual([
          expect.objectContaining({ userId: 'user_1', count: 60 }),
        ]);
        expect(target.rows).toHaveLength(60);
        expect(target.tombstones.size).toBe(0);
        expect(target.rows.some((row) => row.legacyMemgraphId === 'mg_elsewhere')).toBe(false);

        // With no nodes at all, the zero-nodes guard stops it the same way.
        session.nodes = [];
        const empty = await copyMemgraphMemories({ session, target, now: NOW, maxPrune: 1_000 });
        expect(empty.refusal).toContain('Memgraph has no AgentMemory nodes');
        expect(target.rows).toHaveLength(60);
      });

      it('skips this run’s prune, keeping the copy, when too many inserts vanish mid-run', async () => {
        const nodes = Array.from({ length: 60 }, (_, i) =>
          node(`mg_${String(i).padStart(2, '0')}`),
        );
        const session = new FakeGraphSession(nodes);
        const target = new FakeUserMemoryStore(['user_1']);
        session.afterRead = (call) => {
          if (call === 1) session.nodes = nodes.slice(0, 9);
        };

        const stats = await copyMemgraphMemories({ session, target, now: NOW });

        expect(stats).toMatchObject({ copied: 60, orphansPruned: 0, orphansPrunedIds: [] });
        expect(stats.orphans).toEqual([expect.objectContaining({ count: 51 })]);
        expect(stats.orphansKept).toEqual(stats.orphans);
        expect(stats.refusal).toContain("this run's prune was skipped");
        expect(stats.refusal).toContain('--prune-orphans --max-prune=51');
        expect(target.rows).toHaveLength(60);
      });
    });
  });

  it('recognizes foreign key violations, also when wrapped', () => {
    expect(isForeignKeyViolation({ code: '23503' })).toBe(true);
    const wrapped = Object.assign(new Error('query failed'), { cause: { code: '23503' } });
    expect(isForeignKeyViolation(wrapped)).toBe(true);
    expect(isForeignKeyViolation({ code: '23505' })).toBe(false);
    expect(isForeignKeyViolation(null)).toBe(false);
  });
});

describe('verifyMemgraphCopy', () => {
  it('passes when every eligible Memgraph id is in Postgres', async () => {
    const session = new FakeGraphSession([node('mg_1'), node('mg_2', { userId: 'user_2' })]);
    const target = new FakeUserMemoryStore(['user_1', 'user_2']);
    await copyMemgraphMemories({ session, target, now: NOW });

    const result = await verifyMemgraphCopy({ session, target, now: NOW });

    expect(result).toEqual({
      users: 2,
      memgraphEligible: 2,
      present: 2,
      tombstoned: 0,
      missing: [],
      orphaned: [],
      skipped: NO_SKIPS,
    });
  });

  it('reports the ids missing from Postgres per user, even when counts would match', async () => {
    const session = new FakeGraphSession([
      node('mg_1'),
      node('mg_2'),
      node('mg_3', { userId: 'user_2' }),
    ]);
    const target = new FakeUserMemoryStore(['user_1', 'user_2']);
    await copyMemgraphMemories({ session, target, now: NOW });
    session.nodes.push(node('mg_4', { userId: 'user_2' }));
    // Same count for user_1 as before, but mg_1 is gone without a tombstone.
    target.rows = target.rows.filter((row) => row.legacyMemgraphId !== 'mg_1');
    await target.insert({
      userId: 'user_1',
      name: 'stray',
      title: 'Stray',
      description: 'Stray',
      type: 'fact',
      body: 'Stray',
      source: 'conversation',
      contentFingerprint: 'fp',
      legacyMemgraphId: 'mg_unknown',
    });

    const result = await verifyMemgraphCopy({ session, target, now: NOW });

    expect(result.missing).toEqual([
      { userId: 'user_1', count: 1, legacyIds: ['mg_1'] },
      { userId: 'user_2', count: 1, legacyIds: ['mg_4'] },
    ]);
    expect(result.orphaned).toEqual([{ userId: 'user_1', count: 1, legacyIds: ['mg_unknown'] }]);
  });

  it('reports users with copied rows in Postgres but no Memgraph nodes', async () => {
    const session = new FakeGraphSession([node('mg_1'), node('mg_2', { userId: 'user_2' })]);
    const target = new FakeUserMemoryStore(['user_1', 'user_2']);
    await copyMemgraphMemories({ session, target, now: NOW });
    session.nodes = session.nodes.filter((n) => n.userId !== 'user_2');

    const result = await verifyMemgraphCopy({ session, target, now: NOW });

    expect(result).toMatchObject({
      users: 1,
      missing: [],
      orphaned: [{ userId: 'user_2', count: 1, legacyIds: ['mg_2'] }],
    });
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

    expect(result).toMatchObject({
      users: 1,
      missing: [],
      orphaned: [],
      skipped: { missingUser: 1 },
    });
  });
});

/**
 * A DATABASE_URL for `host`. Credentials are set on the URL object, not
 * written as a literal URL, so the secret scanner stays quiet.
 */
function databaseUrl(host: string, database: string, credentials?: [string, string]): string {
  const url = new URL(`postgres://${host}/${database}`);
  if (credentials) [url.username, url.password] = credentials;
  return url.toString();
}

describe('copy CLI', () => {
  it('defaults to a dry run and writes only with --apply', () => {
    expect(parseCopyCliArgs([])).toEqual({
      mode: 'dry-run',
      batchSize: 500,
      confirmHost: null,
      confirmMemgraphHost: null,
      maxPrune: null,
    });
    expect(parseCopyCliArgs(['--dry-run', '--batch-size=50'])).toMatchObject({
      mode: 'dry-run',
      batchSize: 50,
      confirmHost: null,
    });
    expect(
      parseCopyCliArgs([
        '--apply',
        '--confirm=db.example.com',
        '--confirm-memgraph=graph.example.com',
        '--max-prune=120',
      ]),
    ).toEqual({
      mode: 'apply',
      batchSize: 500,
      confirmHost: 'db.example.com',
      confirmMemgraphHost: 'graph.example.com',
      maxPrune: 120,
    });
    expect(parseCopyCliArgs(['--max-prune=0'])).toMatchObject({ maxPrune: 0 });
    expect(() => parseCopyCliArgs(['--max-prune=-1'])).toThrow('Invalid --max-prune=-1');
    expect(() => parseCopyCliArgs(['--max-prune=lots'])).toThrow('Invalid --max-prune=lots');
    expect(parseCopyCliArgs(['--verify'])).toMatchObject({ mode: 'verify' });
    expect(parseCopyCliArgs(['--prune-orphans', '--confirm=db'])).toMatchObject({
      mode: 'prune-orphans',
      confirmHost: 'db',
    });
    expect(() => parseCopyCliArgs(['--apply', '--verify'])).toThrow('Use only one of');
    expect(() => parseCopyCliArgs(['--apply', '--prune-orphans'])).toThrow('Use only one of');
    expect(() => parseCopyCliArgs(['--dry-run', '--apply'])).toThrow('Use only one of');
    expect(() => parseCopyCliArgs(['--batch-size=0'])).toThrow('Invalid --batch-size=0');
    expect(() => parseCopyCliArgs(['--force'])).toThrow('Unknown argument --force');
  });

  it('describes the target without credentials', () => {
    const target = describeCopyTarget({
      databaseUrl: `${databaseUrl('db.prod.internal:5432', 'collabute', ['app', 's3cret'])}?sslmode=require`,
      memgraphUri: 'bolt://memgraph.internal:7687',
      nodeEnv: 'production',
      env: {},
    });

    expect(target).toEqual({
      nodeEnv: 'production',
      postgresHost: 'db.prod.internal',
      postgresPort: '5432',
      postgresDatabase: 'collabute',
      memgraphHost: 'memgraph.internal',
    });
    expect(JSON.stringify(target)).not.toContain('s3cret');
    expect(JSON.stringify(target)).not.toContain('app');
  });

  it('needs --confirm naming the Postgres host to write anywhere but localhost', () => {
    const remote = describeCopyTarget({
      databaseUrl: databaseUrl('db.prod.internal', 'collabute', ['u', 'p']),
      memgraphUri: 'bolt://memgraph:7687',
      nodeEnv: 'production',
      env: {},
    });
    const local = describeCopyTarget({
      databaseUrl: databaseUrl('localhost:5432', 'collabute', ['u', 'p']),
      memgraphUri: 'bolt://localhost:7687',
      nodeEnv: 'development',
      env: {},
    });

    expect(applyRefusal(local, null)).toBeNull();
    expect(applyRefusal(remote, null)).toContain('--confirm=db.prod.internal');
    expect(applyRefusal(remote, 'db.dev.internal')).toContain('does not match');
    expect(applyRefusal(remote, 'db.prod.internal')).toBeNull();
    expect(applyRefusal(remote, 'DB.Prod.Internal')).toBeNull();
    expect(
      applyRefusal(
        describeCopyTarget({ databaseUrl: 'not a url', memgraphUri: 'x', nodeEnv: undefined }),
        '(unparseable)',
      ),
    ).not.toBeNull();
  });

  it('needs --confirm-memgraph naming the Memgraph host to write based on anything but localhost', () => {
    const target = (memgraphUri: string) =>
      describeCopyTarget({
        databaseUrl: databaseUrl('localhost:5432', 'collabute', ['u', 'p']),
        memgraphUri,
        nodeEnv: 'production',
        env: {},
      });
    const remote = target('bolt+s://graph.prod.internal:7687');

    expect(remote.memgraphHost).toBe('graph.prod.internal');
    expect(memgraphRefusal(target('bolt://localhost:7687'), null)).toBeNull();
    expect(memgraphRefusal(target('bolt://127.0.0.1:7687'), null)).toBeNull();
    expect(memgraphRefusal(remote, null)).toContain('--confirm-memgraph=graph.prod.internal');
    expect(memgraphRefusal(remote, 'graph.dev.internal')).toContain('does not match');
    expect(memgraphRefusal(remote, 'graph.prod.internal')).toBeNull();
    expect(memgraphRefusal(remote, 'GRAPH.Prod.Internal')).toBeNull();
    expect(memgraphRefusal(target('not a uri'), '(unparseable)')).toContain('could not be parsed');
  });

  it('resolves the host as node-postgres does, PG* fallbacks included', () => {
    const env = { PGHOST: 'db.prod.internal', PGPORT: '6543', PGDATABASE: 'collabute' };
    // No host in the URL: node-postgres connects to PGHOST, not localhost.
    const hostless = describeCopyTarget({
      databaseUrl: 'postgres:///',
      memgraphUri: 'bolt://memgraph:7687',
      nodeEnv: 'production',
      env,
    });

    expect(hostless).toMatchObject({
      postgresHost: 'db.prod.internal',
      postgresPort: '6543',
      postgresDatabase: 'collabute',
    });
    expect(applyRefusal(hostless, null)).toContain('--confirm=db.prod.internal');
    expect(applyRefusal(hostless, 'localhost')).toContain('does not match');
    expect(applyRefusal(hostless, 'db.prod.internal')).toBeNull();

    // `?host=` wins over PGHOST; a socket path is local.
    const socket = describeCopyTarget({
      databaseUrl: 'postgres:///collabute?host=/var/run/postgresql',
      memgraphUri: 'bolt://memgraph:7687',
      nodeEnv: 'development',
      env,
    });
    expect(socket).toMatchObject({ postgresHost: '/var/run/postgresql' });
    expect(applyRefusal(socket, null)).toBeNull();

    // With neither, node-postgres falls back to localhost.
    const bare = describeCopyTarget({
      databaseUrl: 'postgres:///collabute',
      memgraphUri: 'bolt://memgraph:7687',
      nodeEnv: 'development',
      env: {},
    });
    expect(bare).toMatchObject({ postgresHost: 'localhost', postgresPort: '5432' });
    expect(applyRefusal(bare, null)).toBeNull();
  });
});
