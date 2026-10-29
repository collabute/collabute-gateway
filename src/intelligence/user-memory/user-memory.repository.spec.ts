import { drizzle } from 'drizzle-orm/node-postgres';
import * as schema from '@/database/schema';
import { DrizzleUserMemoryStore } from './user-memory.repository';

interface CapturedQuery {
  text: string;
  values: unknown[];
}

/** A pg client that records every query and returns no rows. */
function capturingStore() {
  const queries: CapturedQuery[] = [];
  const client = {
    query: async (config: string | { text: string; values?: unknown[] }, values?: unknown[]) => {
      const text = typeof config === 'string' ? config : config.text;
      queries.push({
        text,
        values: values ?? (typeof config === 'string' ? [] : config.values) ?? [],
      });
      return { rows: [], rowCount: 0, fields: [], command: '' };
    },
  };
  const db = drizzle({ client: client as never, schema });
  return { store: new DrizzleUserMemoryStore(() => db), queries };
}

const NOW = new Date('2026-10-29T12:00:00Z');

describe('DrizzleUserMemoryStore SQL', () => {
  it('ranks candidates with Postgres full-text search, scoped to the user and unexpired', async () => {
    const { store, queries } = capturingStore();

    await store.listCandidates('user_1', 'launch or budget', NOW);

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

    await store.listCandidates('user_1', null, NOW);

    expect(queries[0].text).not.toContain('websearch_to_tsquery');
  });

  it('serializes writes for one user with a transaction-scoped advisory lock', async () => {
    const { store, queries } = capturingStore();

    await store.withUserLock('user_1', async (tx) => {
      await tx.findByName('user_1', 'prefers-tea');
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

    await store.enforceCap('user_1', 500, NOW);

    expect(queries).toHaveLength(2);
    expect(queries[0].text).toMatch(/^delete from "user_memories" where/);
    expect(queries[0].text).toContain('"user_memories"."expires_at" <= $');
    expect(queries[1].text).toMatch(/^delete from "user_memories" where/);
    expect(queries[1].text).toContain(
      'order by "user_memories"."last_referenced_at" desc, "user_memories"."updated_at" desc',
    );
    expect(queries[1].text).toMatch(/offset \$\d+/);
    expect(queries[1].values).toEqual(expect.arrayContaining(['user_1', 500]));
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
