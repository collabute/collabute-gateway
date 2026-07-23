export interface GuardSql {
  <T extends readonly unknown[]>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): PromiseLike<T>;
}

interface PgQueryable {
  query(queryText: string, values?: unknown[]): Promise<{ rows: unknown[] }>;
}

export function createPgSqlAdapter(queryable: PgQueryable): GuardSql {
  return async <T extends readonly unknown[]>(
    strings: TemplateStringsArray,
    ...values: unknown[]
  ): Promise<T> => {
    let queryText = strings[0] ?? '';
    for (let index = 0; index < values.length; index += 1) {
      queryText += `$${index + 1}${strings[index + 1] ?? ''}`;
    }

    const result = await queryable.query(queryText, values);
    return result.rows as unknown as T;
  };
}
