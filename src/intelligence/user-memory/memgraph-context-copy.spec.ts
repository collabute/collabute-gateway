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

/** Postgres stand-in: rows per table (with the parent key on children); inserts add them. */
function fakeDb(initial: Record<string, Array<Record<string, unknown>>>, markers: string[] = []) {
  const tables = new Map(Object.entries(initial).map(([k, v]) => [k, [...v]]));
  const markerSet = new Set(markers);
  const inserted: Record<string, Array<Record<string, unknown>>> = {};
  const childOf: Record<string, [string, string]> = {
    hub_documents: ['hub_document_sections', 'documentId'],
    company_brain_sources: ['company_brain_chunks', 'sourceId'],
  };
  const db = {
    execute: async (query: SQL) => {
      const text = dialect.sqlToQuery(query).sql;
      if (text.includes('memgraph_copy_markers')) {
        return { rows: [...markerSet].map((label) => ({ label })) };
      }
      const table = /from "(\w+)"/.exec(text)?.[1];
      if (!table) return { rows: [], rowCount: 0 };
      const rows = tables.get(table) ?? [];
      if (text.includes('not exists')) {
        const [child, key] = childOf[table];
        const used = new Set((tables.get(child) ?? []).map((row) => String(row[key])));
        return {
          rows: rows.filter((row) => !used.has(String(row.id))).map((row) => ({ id: row.id })),
        };
      }
      return { rows: rows.map((row) => ({ key: String(row.id ?? row.organizationId) })) };
    },
    insert: (table: PgTable) => ({
      values: (values: Record<string, unknown> | Array<Record<string, unknown>>) => {
        const name = getTableName(table);
        const rows = Array.isArray(values) ? values : [values];
        const add = () => {
          if (name === 'memgraph_copy_markers') {
            for (const row of rows) markerSet.add(String(row.label));
            return rows;
          }
          tables.set(name, [...(tables.get(name) ?? []), ...rows]);
          (inserted[name] ??= []).push(...rows);
          return rows;
        };
        return {
          onConflictDoNothing: () => ({
            returning: async () => add(),
            then: (resolve: (v: unknown) => unknown) => resolve(add()),
          }),
        };
      },
    }),
  };
  return { db, inserted, markerSet };
}

const doc = (id: string) => ({ id, organizationId: 'org_1', ownerId: 'user_1', name: `${id}.txt` });
const section = (id: string, documentId: string) => ({ id, content: 'x', extra: { documentId } });

describe('copyMemgraphContext', () => {
  it('copies documents and their sections the first time, and marks documents copied', async () => {
    const { db, inserted, markerSet } = fakeDb({});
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
    expect(markerSet.has('HubDocument')).toBe(true);
  });

  it('does not bring back a document deleted after the first copy, nor its sections', async () => {
    // d2 was copied and then deleted by its owner; d1 is still there.
    const { db, inserted } = fakeDb(
      { hub_documents: [{ id: 'd1' }], hub_document_sections: [{ id: 's1', documentId: 'd1' }] },
      ['HubDocument'],
    );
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

  it('copies every document when a re-upload before the copy already matches one', async () => {
    // d1 was uploaded again after the deploy (same id, its own sections); no copy has run yet.
    const { db, inserted } = fakeDb({
      hub_documents: [{ id: 'd1' }],
      hub_document_sections: [{ id: 'new_s1', documentId: 'd1' }],
    });
    await copyMemgraphContext({
      session: fakeSession({
        HubDocument: [doc('d1'), doc('d2')],
        HubDocumentSection: [section('s1', 'd1'), section('s2', 'd2')],
      }),
      db: db as never,
      write: true,
    });
    expect(inserted.hub_documents.map((row) => row.id)).toEqual(['d2']);
    // d1 keeps only its new sections.
    expect(inserted.hub_document_sections.map((row) => row.id)).toEqual(['s2']);
  });
});
