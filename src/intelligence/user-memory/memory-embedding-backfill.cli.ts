import { Pool } from 'pg';
import { parse as parseConnectionString } from 'pg-connection-string';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { ConfigService } from '@/core/config/config.service';
import { loadEnv } from '@/core/config/env';
import type { RedisService } from '@/core/redis/redis.service';
import { createDatabasePoolConfig } from '@/database/pool';
import * as schema from '@/database/schema';
import { EmbeddingService } from '@/intelligence/context-graph/services/embedding.service';
import {
  DEFAULT_BACKFILL_BATCH_SIZE,
  MAX_BACKFILL_BATCH_SIZE,
  backfillMemoryEmbeddings,
} from './memory-embedding-backfill';
import { safeErrorSummary } from './user-memory.embedding';
import { DrizzleUserMemoryStore } from './user-memory.repository';
import type { MemoryEmbedder } from './user-memory.types';

const USAGE = `Embed Flow's memories that have no embedding yet (user_memories.embedding).

Usage: tsx scripts/backfill-user-memory-embeddings.ts
         [--dry-run | --apply] [--confirm=<postgres host>] [--batch-size=N]

  --dry-run     (default) count the memories without an embedding and the
                batches an --apply would send; embeds and writes nothing
  --apply       embed them and write the embeddings. Only rows still without
                one and unchanged since read are written, so it is safe to
                rerun. Needs --confirm off localhost
  --confirm     the Postgres host this run writes to, as printed in the header
  --batch-size  memories per embedding request, 1..${MAX_BACKFILL_BATCH_SIZE} (default ${DEFAULT_BACKFILL_BATCH_SIZE})

Reads DATABASE_URL and OPENROUTER_API_KEY from the environment.`;

/** Exit code when the arguments don't allow the run (e.g. a missing --confirm). */
export const USAGE_EXIT_CODE = 2;

export interface BackfillCliOptions {
  mode: 'dry-run' | 'apply' | 'help';
  batchSize: number;
  confirmHost: string | null;
}

export function parseBackfillCliArgs(argv: string[]): BackfillCliOptions {
  const modes = new Set<'dry-run' | 'apply'>();
  let batchSize = DEFAULT_BACKFILL_BATCH_SIZE;
  let confirmHost: string | null = null;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') return { mode: 'help', batchSize, confirmHost };
    if (arg === '--dry-run') modes.add('dry-run');
    else if (arg === '--apply') modes.add('apply');
    else if (arg.startsWith('--confirm=')) {
      confirmHost = arg.slice('--confirm='.length).trim() || null;
    } else if (arg.startsWith('--batch-size=')) {
      const raw = arg.slice('--batch-size='.length);
      batchSize = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > MAX_BACKFILL_BATCH_SIZE) {
        throw new Error(`Invalid ${arg}: use 1..${MAX_BACKFILL_BATCH_SIZE}`);
      }
    } else {
      throw new Error(`Unknown argument ${arg}\n\n${USAGE}`);
    }
  }
  if (modes.size > 1) throw new Error(`Use only one of --dry-run and --apply\n\n${USAGE}`);
  return { mode: [...modes][0] ?? 'dry-run', batchSize, confirmHost };
}

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** The Postgres host node-postgres would connect to, or null when unparseable. */
export function postgresHostOf(
  databaseUrl: string,
  env: Record<string, string | undefined> = process.env,
): string | null {
  try {
    return parseConnectionString(databaseUrl).host || env.PGHOST || 'localhost';
  } catch {
    return null;
  }
}

/** Why --apply may not write to `host`, or null when it may. */
export function backfillApplyRefusal(
  host: string | null,
  confirmHost: string | null,
): string | null {
  if (host === null) {
    return 'DATABASE_URL could not be parsed, so its host cannot be confirmed; nothing was written.';
  }
  const lower = host.toLowerCase();
  if (LOCAL_HOSTS.has(lower) || lower.startsWith('/')) return null;
  if (confirmHost?.toLowerCase() === lower) return null;
  return confirmHost
    ? `--confirm=${confirmHost} does not match the Postgres host ${host}; nothing was written.`
    : `Postgres is not on localhost: rerun with --confirm=${host} to write to it.`;
}

/** EmbeddingService outside Nest: env config, no Redis cache. */
function cliEmbedder(): MemoryEmbedder {
  const config = { get: (key: string) => process.env[key] } as unknown as ConfigService;
  const redis = { isAvailable: () => false } as unknown as RedisService;
  return new EmbeddingService(config, redis);
}

/** Runs the backfill CLI; resolves to the process exit code. */
export async function runBackfillCli(argv: string[]): Promise<number> {
  const options = parseBackfillCliArgs(argv);
  if (options.mode === 'help') {
    console.log(USAGE);
    return 0;
  }

  loadEnv();
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');
  const host = postgresHostOf(databaseUrl);
  const apply = options.mode === 'apply';
  console.log(`Mode:     ${options.mode}${apply ? ' (writes to Postgres)' : ' (read-only)'}`);
  console.log(`NODE_ENV: ${process.env.NODE_ENV || '(unset)'}`);
  console.log(`Postgres: host=${host ?? '(unparseable)'}`);
  if (apply) {
    const refusal = backfillApplyRefusal(host, options.confirmHost);
    if (refusal) {
      console.error(refusal);
      return USAGE_EXIT_CODE;
    }
  }

  const pool = new Pool({ ...createDatabasePoolConfig(databaseUrl), max: 2 });
  try {
    const db = drizzle(pool, { schema });
    const store = new DrizzleUserMemoryStore(() => db);
    const stats = await backfillMemoryEmbeddings({
      target: store,
      embedder: apply ? cliEmbedder() : null,
      dryRun: !apply,
      batchSize: options.batchSize,
      log: (line) => console.log(line),
    });
    const { failedIds, ...summary } = stats;
    console.log(JSON.stringify({ mode: options.mode, ...summary }, null, 2));
    for (const id of failedIds.slice(0, 50)) console.log(`FAILED id=${id}`);
    if (failedIds.length > 50) console.log(`FAILED … and ${failedIds.length - 50} more`);
    return stats.failed > 0 ? 1 : 0;
  } catch (error) {
    // A summary only: a failed write's error carries the vector and memory text.
    console.error(`Backfill stopped: ${safeErrorSummary(error)}`);
    return 1;
  } finally {
    await pool.end().catch(() => undefined);
  }
}
