import { Pool } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema';

let pool: Pool;
let db: NodePgDatabase<typeof schema>;

export const initializeDatabase = (connectionString: string) => {
  if (!pool) {
    pool = new Pool({ connectionString });
    db = drizzle(pool, { schema });
  }
  return { pool, db };
};

export const getDatabase = () => {
  if (!db) {
    throw new Error('Database not initialized. Call initializeDatabase first.');
  }
  return db;
};

export const getPool = () => {
  if (!pool) {
    throw new Error('Database pool not initialized. Call initializeDatabase first.');
  }
  return pool;
};

export type Database = typeof db;
