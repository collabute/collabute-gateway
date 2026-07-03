import { Pool, type PoolConfig } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema';

let pool: Pool;
let db: NodePgDatabase<typeof schema>;

// Auth guard + entitlement gate issue several queries per request and pages
// fire 4-6 requests concurrently; 5 connections starves the pool under normal
// desktop usage. Neon's pooler endpoint handles far more than 20 clients.
const DEFAULT_POOL_MAX = 20;
const DEFAULT_IDLE_TIMEOUT_MS = 30_000;
// Fail fast: a request stuck waiting 10s for a connection surfaces as a
// mystery slow page. If Neon cold starts trip this, raise to 5_000.
const DEFAULT_CONNECTION_TIMEOUT_MS = 3_000;
const DEFAULT_KEEPALIVE_DELAY_MS = 10_000;
const DEFAULT_MAX_LIFETIME_SECONDS = 600;

function parsePoolMax(value: string | undefined): number {
  if (!value) return DEFAULT_POOL_MAX;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_POOL_MAX;
}

export function createDatabasePoolConfig(connectionString: string): PoolConfig {
  return {
    connectionString,
    max: parsePoolMax(process.env.DATABASE_POOL_MAX),
    idleTimeoutMillis: DEFAULT_IDLE_TIMEOUT_MS,
    connectionTimeoutMillis: DEFAULT_CONNECTION_TIMEOUT_MS,
    keepAlive: true,
    keepAliveInitialDelayMillis: DEFAULT_KEEPALIVE_DELAY_MS,
    maxLifetimeSeconds: DEFAULT_MAX_LIFETIME_SECONDS,
  };
}

export const initializeDatabase = (connectionString: string) => {
  if (!pool) {
    pool = new Pool(createDatabasePoolConfig(connectionString));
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
