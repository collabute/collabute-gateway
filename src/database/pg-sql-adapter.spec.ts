import { createPgSqlAdapter } from '../../scripts/pg-sql-adapter';

describe('createPgSqlAdapter', () => {
  it('converts tagged values to parameterized node-postgres queries', async () => {
    const queryable = {
      query: jest.fn().mockResolvedValue({ rows: [{ acquired: true }] }),
    };
    const sql = createPgSqlAdapter(queryable);

    await expect(sql`SELECT pg_try_advisory_lock(${123}) AS acquired`).resolves.toEqual([
      { acquired: true },
    ]);
    expect(queryable.query).toHaveBeenCalledWith(
      'SELECT pg_try_advisory_lock($1) AS acquired',
      [123],
    );
  });
});
