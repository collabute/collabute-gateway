import { getTableColumns, getTableName, is, SQL, type Table } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

/**
 * Minimal in-memory stand-in for DrizzleService.db, enough for services that
 * use select/insert/update/delete (with `returning`) and `and`/`or` of `eq`,
 * `inArray`, `isNull`, `isNotNull`, `gt` and `lt` (against a param or `now()`),
 * and in `set`, `now()` and a `CASE WHEN … THEN NULL ELSE column END`.
 * `execute` only records the statement (see `executed`).
 * Conditions are rendered with the real Postgres dialect and evaluated here. Each statement runs atomically in one microtask, and
 * `transaction` runs one callback at a time, standing in for row locks.
 */

type Row = Record<string, unknown>;

const dialect = new PgDialect();

function columnKeyByName(table: Table): Map<string, string> {
  return new Map(Object.entries(getTableColumns(table)).map(([key, column]) => [column.name, key]));
}

/** Index of the parenthesis closing the one at `open`. */
function closingParen(text: string, open: number): number {
  let depth = 0;
  for (let i = open; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    if (text[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

function stripParens(text: string): string {
  let value = text.trim();
  while (value.startsWith('(') && closingParen(value, 0) === value.length - 1) {
    value = value.slice(1, -1).trim();
  }
  return value;
}

/** Splits on ` and ` / ` or ` outside parentheses. */
function splitTopLevel(text: string, separator: ' and ' | ' or '): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === '(') depth += 1;
    else if (text[i] === ')') depth -= 1;
    else if (depth === 0 && text.slice(i, i + separator.length).toLowerCase() === separator) {
      parts.push(text.slice(start, i));
      start = i + separator.length;
    }
  }
  parts.push(text.slice(start));
  return parts;
}

const epoch = (value: unknown) =>
  value instanceof Date ? value.getTime() : Date.parse(String(value));

function compileExpression(
  expression: string,
  params: unknown[],
  keys: Map<string, string>,
): (row: Row) => boolean {
  const text = stripParens(expression);
  const anyOf = splitTopLevel(text, ' or ');
  if (anyOf.length > 1) {
    const parts = anyOf.map((part) => compileExpression(part, params, keys));
    return (row) => parts.some((part) => part(row));
  }
  const allOf = splitTopLevel(text, ' and ');
  if (allOf.length > 1) {
    const parts = allOf.map((part) => compileExpression(part, params, keys));
    return (row) => parts.every((part) => part(row));
  }

  const list = text.match(/"(\w+)"\s+in\s*\(([^)]*)\)$/i);
  if (list) {
    const key = keys.get(list[1]);
    if (!key) throw new Error(`fake-drizzle unknown column ${list[1]}`);
    const values = list[2].split(',').map((param) => params[Number(param.trim().slice(1)) - 1]);
    return (row: Row) => values.includes(row[key]);
  }

  const match = text.match(/"(\w+)"\s*(=|>|<|is not null|is null)\s*(?:\$(\d+)|(now\(\)))?$/i);
  if (!match) throw new Error(`fake-drizzle cannot evaluate: ${text}`);
  const key = keys.get(match[1]);
  if (!key) throw new Error(`fake-drizzle unknown column ${match[1]}`);
  const operator = match[2].toLowerCase();
  const param = match[3] ? params[Number(match[3]) - 1] : undefined;
  return (row: Row) => {
    const current = row[key];
    const isNull = current === null || current === undefined;
    if (operator === 'is null') return isNull;
    if (operator === 'is not null') return !isNull;
    const value = match[4] ? new Date() : param;
    if (operator === '=') {
      // Timestamp params arrive driver-mapped (ISO strings).
      return current instanceof Date ? current.getTime() === epoch(value) : current === value;
    }
    // Compare timestamps as epoch ms; NULL compares false, as in SQL.
    if (isNull) return false;
    return operator === '>' ? epoch(current) > epoch(value) : epoch(current) < epoch(value);
  };
}

function compile(table: Table, condition: SQL | undefined): (row: Row) => boolean {
  if (!condition) return () => true;
  const { sql, params } = dialect.sqlToQuery(condition);
  return compileExpression(sql, params, columnKeyByName(table));
}

/**
 * Evaluates SQL values in `set` that the fake understands, for one row:
 * `now()` (+ N seconds), and `CASE WHEN <condition> THEN NULL ELSE "column" END`.
 */
function resolveSetValues(table: Table, values: Row, row: Row): Row {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => {
      if (!is(value, SQL)) return [key, value];
      const { sql, params } = dialect.sqlToQuery(value);
      const keys = columnKeyByName(table);
      const caseWhen = sql.match(/^case when (.+) then null else (?:"\w+"\.)?"(\w+)" end$/i);
      if (caseWhen) {
        const otherwise = keys.get(caseWhen[2]);
        if (!otherwise) throw new Error(`fake-drizzle unknown column ${caseWhen[2]}`);
        return [key, compileExpression(caseWhen[1], params, keys)(row) ? null : row[otherwise]];
      }
      const match = sql.match(/now\(\)(?:\s*\+\s*interval\s*'(\d+) seconds')?/i);
      if (!match) throw new Error(`fake-drizzle cannot evaluate set value: ${sql}`);
      return [key, new Date(Date.now() + Number(match[1] ?? 0) * 1000)];
    }),
  );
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
  const executed: string[] = [];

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
            for (const row of matches) Object.assign(row, resolveSetValues(table, values, row));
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
    execute: (statement: SQL) =>
      thenable(() => {
        const { sql, params } = dialect.sqlToQuery(statement);
        executed.push(
          sql.replace(/\$(\d+)/g, (_match, index: string) => String(params[Number(index) - 1])),
        );
        return { rows: [] };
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
    /** Statements passed to `execute`, with params inlined. */
    executed: () => [...executed],
  };
}
