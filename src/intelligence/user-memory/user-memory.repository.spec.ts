import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '@/database/schema';
import { DrizzleUserMemoryStore } from './user-memory.repository';

interface CapturedQuery {
  text: string;
  values: unknown[];
}

/**
 * A pg client that records every query and returns no rows, or the rows
 * `respond` gives for a query (as arrays, in select order, the way drizzle
 * asks pg for them).
 */
function capturingStore(respond: (text: string) => unknown[][] = () => []) {
  const queries: CapturedQuery[] = [];
  const client = {
    query: async (config: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
      const text = typeof config === 'string' ? config : config.text;
      queries.push({
        text,
        values: values ?? (typeof config === 'string' ? [] : config.values) ?? [],
      });
      const rows = respond(text);
      return { rows, rowCount: rows.length, fields: [], command: '' };
    },
  };
  const db = drizzle({ client: client as never, schema });
  return { store: new DrizzleUserMemoryStore(() => db), queries };
}

const NOW = new Date('2026-10-29T12:00:00Z');

describe('DrizzleUserMemoryStore SQL', () => {
  it('ranks candidates with Postgres full-text search, scoped to the user and unexpired', async () => {
    const { store, queries } = capturingStore();

    await store.listCandidates('user_1', null, 'launch or budget', NOW);

    const [query] = queries;
    expect(query.text).toContain('to_tsvector($');
    expect(query.text).toContain('websearch_to_tsquery($');
    expect(query.text).toContain('ts_rank(doc, q)');
    expect(query.text).toContain('"user_memories"."user_id" = $');
    expect(query.text).toMatch(
      /"user_memories"\."expires_at" is null or "user_memories"\."expires_at" > \$/,
    );
    expect(query.values).toEqual(expect.arrayContaining(['english', 'launch or budget', 'user_1']));
  });

  it('skips full-text search when there is no query', async () => {
    const { store, queries } = capturingStore();

    await store.listCandidates('user_1', null, null, NOW);

    expect(queries[0].text).not.toContain('websearch_to_tsquery');
    expect(queries[0].text).not.toContain('organization_id');
  });

  it('shows the org’s memories and those with no org when the org is known', async () => {
    const { store, queries } = capturingStore();

    await store.listCandidates('user_1', 'org_1', null, NOW);
    await store.findByName('user_1', 'org_1', 'prefers-tea');
    await store.findByFingerprint('user_1', 'org_1', 'fp');
    await store.deleteByName('user_1', 'org_1', 'prefers-tea');

    const scoped = queries.filter((query) => /^(select|delete)/.test(query.text));
    expect(scoped).toHaveLength(4);
    for (const query of scoped) {
      expect(query.text).toContain(
        '("user_memories"."organization_id" is null or "user_memories"."organization_id" = $',
      );
      expect(query.values).toContain('org_1');
    }
  });

  it('serializes writes for one user with a transaction-scoped advisory lock', async () => {
    const { store, queries } = capturingStore();

    await store.withUserLock('user_1', async (tx) => {
      await tx.findByName('user_1', null, 'prefers-tea');
    });

    expect(queries.map((query) => query.text.trim().split(/\s+/)[0].toLowerCase())).toEqual([
      'begin',
      'select',
      'select',
      'commit',
    ]);
    expect(queries[1].text).toContain('pg_advisory_xact_lock(hashtext($1))');
    expect(queries[1].values).toEqual(['user_memories:user_1']);
  });

  it('evicts expired memories, then all but the most recently used past the cap', async () => {
    const { store, queries } = capturingStore();

    await expect(store.enforceCap('user_1', 500, NOW)).resolves.toEqual({
      expired: 0,
      evicted: 0,
    });

    const deletes = queries.filter((query) => query.text.startsWith('delete'));
    expect(deletes).toHaveLength(2);
    expect(deletes[0].text).toMatch(/^delete from "user_memories" where/);
    expect(deletes[0].text).toContain('"user_memories"."expires_at" <= $');
    expect(deletes[1].text).toMatch(/^delete from "user_memories" where/);
    expect(deletes[1].text).toContain(
      'order by "user_memories"."last_referenced_at" desc, "user_memories"."updated_at" desc',
    );
    expect(deletes[1].text).toMatch(/offset \$\d+/);
    expect(deletes[1].values).toEqual(expect.arrayContaining(['user_1', 500]));
  });

  it.each([
    ['deleted', (store: DrizzleUserMemoryStore) => store.deleteByName('user_1', null, 'tea')],
    ['forgotten', (store: DrizzleUserMemoryStore) => store.deleteByConversation('user_1', 'c')],
    ['evicted', (store: DrizzleUserMemoryStore) => store.enforceCap('user_1', 500, NOW)],
  ])(
    'tombstones copied memories it removes (%s) in the same transaction',
    async (reason, remove) => {
      const { store, queries } = capturingStore((text) =>
        text.startsWith('delete') && (reason !== 'evicted' || text.includes('offset'))
          ? [
              ['user_1', 'mg_1'],
              ['user_1', null],
            ]
          : [],
      );

      await remove(store);

      const verbs = queries.map((query) => query.text.trim().split(/\s+/)[0].toLowerCase());
      const insertAt = verbs.indexOf('insert');
      expect(verbs.slice(insertAt - 2, insertAt + 2)).toEqual([
        'begin',
        'delete',
        'insert',
        'commit',
      ]);
      const insert = queries[insertAt];
      expect(insert.text).toContain('insert into "user_memory_legacy_tombstones"');
      expect(insert.text).toContain('on conflict do nothing');
      expect(insert.values).toEqual(['mg_1', 'user_1', reason]);
      expect(queries[insertAt - 1].text).toContain('returning "user_id", "legacy_memgraph_id"');
    },
  );

  it('reads tombstoned legacy ids', async () => {
    const { store, queries } = capturingStore(() => [['mg_2']]);

    await expect(store.tombstonedLegacyIds(['mg_1', 'mg_2'])).resolves.toEqual(new Set(['mg_2']));
    expect(queries[0].text).toContain('from "user_memory_legacy_tombstones"');
  });

  it('marks memories used without changing updated_at', async () => {
    const { store, queries } = capturingStore();

    await store.touch('user_1', ['mem_1', 'mem_2'], NOW);

    expect(queries[0].text).toContain('"last_referenced_at" = $1');
    expect(queries[0].text).toContain('"updated_at" = "user_memories"."updated_at"');
    expect(queries[0].values).toEqual(expect.arrayContaining(['user_1', 'mem_1', 'mem_2']));
  });

  it('copies legacy memories idempotently on legacy_memgraph_id', async () => {
    const { store, queries } = capturingStore();

    await store.insertLegacy({
      userId: 'user_1',
      name: 'prefers-tea',
      title: 'Prefers tea',
      description: 'Prefers tea',
      type: 'preference',
      body: 'Prefers tea',
      source: 'conversation',
      contentFingerprint: 'fp',
      legacyMemgraphId: 'mg_1',
    });

    expect(queries[0].text).toContain('on conflict ("legacy_memgraph_id") do nothing');
  });
});

describe('DrizzleUserMemoryStore embeddings SQL', () => {
  it('never reads the embedding column back', async () => {
    const { store, queries } = capturingStore();

    await store.findByFingerprint('user_1', 'org_1', 'fp');
    await store.findByName('user_1', 'org_1', 'name');
    await store.getByIds('user_1', ['mem_1']);
    await store.insert({
      userId: 'user_1',
      name: 'n',
      title: 't',
      description: 'd',
      type: 'fact',
      body: 'b',
      source: 'conversation',
      contentFingerprint: 'fp',
      embedding: [0.5, 0.25],
    });

    for (const query of queries.slice(0, 3)) expect(query.text).not.toContain('"embedding"');
    const [insertSql, returning] = queries[3].text.split(' returning ');
    expect(insertSql).toContain('"embedding"');
    expect(returning).not.toContain('"embedding"');
    expect(queries[3].values).toContain('[0.5,0.25]');
  });

  it('finds a similar memory of the same type, user and org, by exact distance', async () => {
    const { store, queries } = capturingStore();

    await store.findSimilar('user_1', 'org_1', 'fact', [0.1, 0.2], 0.8, NOW);

    const [query] = queries;
    expect(query.text).toContain('"user_memories"."user_id" = $');
    expect(query.text).toContain('"user_memories"."organization_id" = $');
    expect(query.text).toContain('"user_memories"."type" = $');
    expect(query.text).toContain('"user_memories"."embedding" is not null');
    expect(query.text).toMatch(/1 - \("user_memories"\."embedding" <=> \$\d+::vector\) >= \$/);
    // Ordered by similarity, not the bare distance an HNSW scan would serve
    // before filtering by user.
    expect(query.text).toMatch(
      /order by 1 - \("user_memories"\."embedding" <=> \$\d+::vector\) desc/,
    );
    expect(query.values).toEqual(
      expect.arrayContaining(['user_1', 'org_1', 'fact', '[0.1,0.2]', 0.8]),
    );
  });

  it('merges only within exactly the request’s org scope', async () => {
    const { store, queries } = capturingStore();

    await store.findSimilar('user_1', 'org_1', 'fact', [0.1, 0.2], 0.8, NOW);
    await store.findSimilar('user_1', null, 'fact', [0.1, 0.2], 0.8, NOW);

    expect(queries[0].text).toContain('"user_memories"."organization_id" = $');
    expect(queries[0].text).not.toContain('"user_memories"."organization_id" is null');
    expect(queries[1].text).toContain('"user_memories"."organization_id" is null');
    expect(queries[1].text).not.toContain('"user_memories"."organization_id" = $');
  });

  it('leaves out NaN similarities (a zero vector) when merging and scoring', async () => {
    const { store, queries } = capturingStore();

    await store.findSimilar('user_1', 'org_1', 'fact', [0.1, 0.2], 0.8, NOW);
    await store.listSimilarities('user_1', 'org_1', [0.1, 0.2], NOW);

    for (const query of queries) {
      expect(query.text).toMatch(
        /1 - \("(user_memories"\.")?embedding" <=> \$\d+::vector\) <> 'NaN'::double precision/,
      );
    }
  });

  it('scores every embedded active memory of the user against a query', async () => {
    const { store, queries } = capturingStore();

    await store.listSimilarities('user_1', null, [0.1, 0.2], NOW);

    const [query] = queries;
    expect(query.text).toContain('<=> $1::vector');
    expect(query.text).toContain('"user_memories"."user_id" = $');
    expect(query.text).toContain('"user_memories"."embedding" is not null');
    expect(query.text).not.toContain('organization_id');
    expect(query.text).not.toContain('order by');
  });

  it('backfills only rows still without an embedding and with the text it embedded', async () => {
    const { store, queries } = capturingStore();

    await store.listMissingEmbeddings('mem_9', 20);
    await store.setEmbedding({ id: 'mem_1', title: 't', description: 'd', body: 'b' }, [1, 0]);

    expect(queries[0].text).toContain('"user_memories"."embedding" is null');
    expect(queries[0].text).toContain('"user_memories"."id" > $');
    expect(queries[0].text).toContain('order by "user_memories"."id"');
    expect(queries[1].text).toContain('"updated_at" = "user_memories"."updated_at"');
    expect(queries[1].text).toContain('"user_memories"."embedding" is null');
    expect(queries[1].text).toContain('"user_memories"."body" = $');
    expect(queries[1].values).toEqual(expect.arrayContaining(['[1,0]', 'mem_1', 't', 'd', 'b']));
  });
});
