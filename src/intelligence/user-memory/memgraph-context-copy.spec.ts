import { PgDialect } from 'drizzle-orm/pg-core';
import { getTableName, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { copyMemgraphContext } from './memgraph-context-copy.cli';

const dialect = new PgDialect();

/** Memgraph nodes per label, matched on the label in each copy spec's Cypher. */
function fakeSession(nodes: Record<string, Array<Record<string, unknown>>>) {
  return {
    run: async (cypher: string) => {
      const label = /MATCH \((?:\w+:\w+\)-\[:\w+\]->\()?n:(\w+)\)/.exec(cypher)?.[1] ?? '';
      return {
        records: (nodes[label] ?? []).map(({ extra, ...n }) => ({
          get: (key: string) =>
            key === 'n' ? n : ((extra as Record<string, unknown> | undefined)?.[key] ?? null),
        })),
      };
    },
  };
}

/** Postgres stand-in: tables hold row keys; inserts add them. */
function fakeDb(initial: Record<string, string[]>) {
  const tables = new Map(Object.entries(initial).map(([k, v]) => [k, new Set(v)]));
  const inserted: Record<string, Array<Record<string, unknown>>> = {};
  const db = {
    execute: async (query: SQL) => {
      const text = dialect.sqlToQuery(query).sql;
      const table = /from "(\w+)"/.exec(text)?.[1];
      if (!table) return { rows: [], rowCount: 0 };
      return { rows: [...(tables.get(table) ?? [])].map((key) => ({ key })) };
    },
    insert: (table: PgTable) => ({
      values: (rows: Array<Record<string, unknown>>) => ({
        onConflictDoNothing: () => ({
          returning: async () => {
            const name = getTableName(table);
            const set = tables.get(name) ?? new Set<string>();
            tables.set(name, set);
            for (const row of rows) set.add(String(row.id ?? row.organizationId));
            (inserted[name] ??= []).push(...rows);
            return rows;
          },
        }),
      }),
    }),
  };
  return { db, inserted };
}

const doc = (id: string) => ({ id, organizationId: 'org_1', ownerId: 'user_1', name: `${id}.txt` });
const section = (id: string, documentId: string) => ({ id, content: 'x', extra: { documentId } });

describe('copyMemgraphContext', () => {
  it('copies documents and their sections the first time', async () => {
    const { db, inserted } = fakeDb({});
    const reports = await copyMemgraphContext({
      session: fakeSession({
        HubDocument: [doc('d1'), doc('d2')],
        HubDocumentSection: [section('s1', 'd1'), section('s2', 'd2')],
      }),
      db: db as never,
      write: true,
    });

    expect(inserted.hub_documents.map((row) => row.id)).toEqual(['d1', 'd2']);
    expect(inserted.hub_document_sections.map((row) => row.id)).toEqual(['s1', 's2']);
    expect(reports.find((r) => r.label === 'HubDocument')).toMatchObject({
      inserted: 2,
      missing: 0,
    });
  });

  it('does not bring back a document deleted after the first copy, nor its sections', async () => {
    // d2 was copied and then deleted by its owner; d1 is still there.
    const { db, inserted } = fakeDb({ hub_documents: ['d1'], hub_document_sections: ['s1'] });
    const reports = await copyMemgraphContext({
      session: fakeSession({
        HubDocument: [doc('d1'), doc('d2')],
        HubDocumentSection: [section('s1', 'd1'), section('s2', 'd2')],
      }),
      db: db as never,
      write: true,
    });

    expect(inserted.hub_documents).toBeUndefined();
    expect(inserted.hub_document_sections).toBeUndefined();
    expect(reports.find((r) => r.label === 'HubDocument')).toMatchObject({
      skipped: 1,
      missing: 0,
    });
    expect(reports.find((r) => r.label === 'HubDocumentSection')).toMatchObject({
      skipped: 1,
      missing: 0,
    });
  });

  it('counts sections of documents a dry run would copy', async () => {
    const { db } = fakeDb({});
    const reports = await copyMemgraphContext({
      session: fakeSession({ HubDocument: [doc('d1')], HubDocumentSection: [section('s1', 'd1')] }),
      db: db as never,
      write: false,
    });
    expect(reports.find((r) => r.label === 'HubDocumentSection')).toMatchObject({
      missing: 1,
      skipped: 0,
    });
  });

  it('copies suggestion outcomes with the reviewing user, and skips ones without a user', async () => {
    const { db, inserted } = fakeDb({});
    await copyMemgraphContext({
      session: fakeSession({
        Outcome: [
          {
            id: 's1_outcome',
            organizationId: 'org_1',
            suggestionId: 's1',
            action: 'approved',
            titleModified: true,
            extra: { userId: 'user_1', meetingId: 'm1' },
          },
          { id: 's2_feedback', organizationId: 'org_1', suggestionId: 's2', action: 'skipped' },
        ],
      }),
      db: db as never,
      write: true,
    });

    expect(inserted.context_suggestion_outcomes).toEqual([
      expect.objectContaining({
        id: 's1_outcome',
        userId: 'user_1',
        meetingId: 'm1',
        action: 'approved',
        titleModified: true,
      }),
    ]);
  });
});
