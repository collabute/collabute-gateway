import { getTableColumns, getTableName, type SQL, type Table } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * Minimal in-memory stand-in for DrizzleService.db, enough for services that
 * use select/insert/update/delete (with `returning`) and `and(eq, isNull, gt,
 * lt)` conditions. Conditions are rendered with the real Postgres dialect and
 * evaluated here. Each statement runs atomically in one microtask, and
 * `transaction` runs one callback at a time, standing in for row locks.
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
      const match = clause.match(/"(\w+)"\s*(=|>|<|is null)\s*(\$(\d+))?/i);
      if (!match) throw new Error(`fake-drizzle cannot evaluate: ${clause}`);
      const key = keys.get(match[1]);
      if (!key) throw new Error(`fake-drizzle unknown column ${match[1]}`);
      const operator = match[2].toLowerCase();
      const value = match[4] ? params[Number(match[4]) - 1] : undefined;
      return (row: Row) => {
        const current = row[key];
        if (operator === 'is null') return current === null || current === undefined;
        if (operator === '=') {
          // Timestamp params arrive driver-mapped (ISO strings).
          return current instanceof Date
            ? current.getTime() === Date.parse(String(value))
            : current === value;
        }
        // Compare timestamps as epoch ms.
        const left = current instanceof Date ? current.getTime() : Date.parse(String(current));
        const right = value instanceof Date ? value.getTime() : Date.parse(String(value));
        return operator === '>' ? left > right : left < right;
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

  const project = (table: Table, rows: Row[], projection?: Record<string, { name: string }>) => {
    if (!projection) return rows.map((row) => ({ ...row }));
    const keys = columnKeyByName(table);
    return rows.map((row) =>
      Object.fromEntries(
        Object.entries(projection).map(([alias, column]) => [alias, row[keys.get(column.name)!]]),
      ),
    );
  };

  let transactions: Promise<unknown> = Promise.resolve();
  let transactionCount = 0;

  const db = {
    select: (projection?: Record<string, { name: string }>) => ({
      from: (table: Table) => ({
        where: (condition?: SQL) => {
          const run = () =>
            project(table, rowsOf(table).filter(compile(table, condition)), projection);
          return {
            ...thenable(run),
            limit: (count: number) => thenable(() => run().slice(0, count)),
            for: (_strength: 'update') => thenable(run),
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
        where: (condition?: SQL) => {
          const run = () => {
            const matches = rowsOf(table).filter(compile(table, condition));
            for (const row of matches) Object.assign(row, values);
            return matches;
          };
          return {
            ...thenable(() => {
              run();
            }),
            returning: (projection?: Record<string, { name: string }>) =>
              thenable(() => project(table, run(), projection)),
          };
        },
      }),
    }),
    delete: (table: Table) => ({
      where: (condition?: SQL) => {
        const run = () => {
          const rows = rowsOf(table);
          const matches = rows.filter(compile(table, condition));
          rows.splice(0, rows.length, ...rows.filter((row) => !matches.includes(row)));
          return matches;
        };
        return {
          ...thenable(() => {
            run();
          }),
          returning: (projection?: Record<string, { name: string }>) =>
            thenable(() => project(table, run(), projection)),
        };
      },
    }),
    transaction: <T>(callback: (tx: unknown) => Promise<T>): Promise<T> => {
      const result = transactions.then(() => {
        transactionCount += 1;
        return callback(db);
      });
      transactions = result.catch(() => undefined);
      return result;
    },
  };

  return {
    db,
    rows: (table: Table) => rowsOf(table),
    transactionCount: () => transactionCount,
  };
}
