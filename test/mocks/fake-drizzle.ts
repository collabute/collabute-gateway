import { getTableColumns, getTableName, type SQL, type Table } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * Minimal in-memory stand-in for DrizzleService.db, enough for services that
 * use select/insert/update/delete with `and(eq, isNull, gt)` conditions.
 * Conditions are rendered with the real Postgres dialect and evaluated here.
 */

type Row = Record<string, unknown>;

const dialect = new PgDialect();

function columnKeyByName(table: Table): Map<string, string> {
  return new Map(Object.entries(getTableColumns(table)).map(([key, column]) => [column.name, key]));
}

function compile(table: Table, condition: SQL | undefined): (row: Row) => boolean {
  if (!condition) return () => true;
  const { sql, params } = dialect.sqlToQuery(condition);
  const keys = columnKeyByName(table);
  const clauses = sql
    .replace(/^\(|\)$/g, '')
    .split(/ and /i)
    .map((clause) => {
      const match = clause.match(/"(\w+)"\s*(=|>|is null)\s*(\$(\d+))?/i);
      if (!match) throw new Error(`fake-drizzle cannot evaluate: ${clause}`);
      const key = keys.get(match[1]);
      if (!key) throw new Error(`fake-drizzle unknown column ${match[1]}`);
      const operator = match[2].toLowerCase();
      const value = match[4] ? params[Number(match[4]) - 1] : undefined;
      return (row: Row) => {
        const current = row[key];
        if (operator === 'is null') return current === null || current === undefined;
        if (operator === '=') return current === value;
        // Timestamp params arrive driver-mapped (ISO strings); compare as epoch ms.
        const left = current instanceof Date ? current.getTime() : Date.parse(String(current));
        const right = value instanceof Date ? value.getTime() : Date.parse(String(value));
        return left > right;
      };
    });
  return (row) => clauses.every((clause) => clause(row));
}

export function createFakeDrizzle() {
  const tables = new Map<string, Row[]>();
  let nextId = 1;
  const rowsOf = (table: Table) => {
    const name = getTableName(table);
    if (!tables.has(name)) tables.set(name, []);
    return tables.get(name)!;
  };

  const thenable = <T>(run: () => T) => ({
    then: (resolve: (value: T) => unknown, reject?: (error: unknown) => unknown) =>
      Promise.resolve().then(run).then(resolve, reject),
    catch: (reject: (error: unknown) => unknown) => Promise.resolve().then(run).catch(reject),
  });

  const db = {
    select: (projection?: Record<string, { name: string }>) => ({
      from: (table: Table) => ({
        where: (condition?: SQL) => {
          const run = () => {
            const matches = rowsOf(table).filter(compile(table, condition));
            if (!projection) return matches.map((row) => ({ ...row }));
            const keys = columnKeyByName(table);
            return matches.map((row) =>
              Object.fromEntries(
                Object.entries(projection).map(([alias, column]) => [
                  alias,
                  row[keys.get(column.name)!],
                ]),
              ),
            );
          };
          return {
            ...thenable(run),
            limit: (count: number) => thenable(() => run().slice(0, count)),
          };
        },
      }),
    }),
    insert: (table: Table) => ({
      values: (values: Row) => {
        const insert = () => {
          const row = { id: `row_${nextId++}`, ...values };
          rowsOf(table).push(row);
          return row;
        };
        return {
          ...thenable(() => {
            insert();
          }),
          onConflictDoUpdate: (config: { target: Array<{ name: string }>; set: Row }) =>
            thenable(() => {
              const keys = columnKeyByName(table);
              const targetKeys = config.target.map((column) => keys.get(column.name)!);
              const existing = rowsOf(table).find((row) =>
                targetKeys.every((key) => row[key] === values[key]),
              );
              if (existing) Object.assign(existing, config.set);
              else insert();
            }),
        };
      },
    }),
    update: (table: Table) => ({
      set: (values: Row) => ({
        where: (condition?: SQL) =>
          thenable(() => {
            for (const row of rowsOf(table).filter(compile(table, condition))) {
              Object.assign(row, values);
            }
          }),
      }),
    }),
    delete: (table: Table) => ({
      where: (condition?: SQL) =>
        thenable(() => {
          const rows = rowsOf(table);
          const keep = rows.filter((row) => !compile(table, condition)(row));
          rows.splice(0, rows.length, ...keep);
        }),
    }),
  };

  return { db, rows: (table: Table) => rowsOf(table) };
}
