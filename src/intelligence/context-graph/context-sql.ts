import { sql, type SQL } from 'drizzle-orm';

/** A text[] literal; empty input gives an empty array, never `IN ()`. */
export function textArray(values: readonly string[]): SQL {
  if (values.length === 0) return sql`ARRAY[]::text[]`;
  return sql`ARRAY[${sql.join(
    values.map((value) => sql`${value}`),
    sql`, `,
  )}]::text[]`;
}

/** A pgvector literal for `<=>` comparisons. */
export function vectorParam(embedding: readonly number[]): SQL {
  return sql`${`[${embedding.join(',')}]`}::vector`;
}

/** Postgres timestamps come back as Date or string depending on the query path. */
export function isoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' && value) {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return '';
}

export function toNumber(value: unknown, fallback = 0): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : fallback;
}
