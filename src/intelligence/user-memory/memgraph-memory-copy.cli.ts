import neo4j from 'neo4j-driver';
import { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { loadEnv } from '@/core/config/env';
import { createDatabasePoolConfig } from '@/database/pool';
import * as schema from '@/database/schema';
import {
  graphDbAuthToken,
  graphDbDriverConfig,
  resolveGraphDbConfig,
} from '@/intelligence/context-graph/graph-db-connection';
import {
  DEFAULT_COPY_BATCH_SIZE,
  copyMemgraphMemories,
  verifyMemgraphCopy,
  type VerifyUserIds,
} from './memgraph-memory-copy';
import { DrizzleUserMemoryStore } from './user-memory.repository';

const USAGE = `Copy Flow's memories from Memgraph into Postgres (user_memories).

Usage: tsx scripts/copy-memgraph-memories.ts [--dry-run | --apply | --verify]
                                             [--confirm=<postgres host>] [--batch-size=N]

  --dry-run     (default) read both stores and print what a copy would do,
                including users over the 500-memory cap; writes nothing
  --apply       copy every AgentMemory node not copied or tombstoned yet, then
                keep each user at the cap. Needs --confirm=<postgres host>
                unless Postgres is on localhost
  --verify      compare Memgraph and Postgres id sets per user; exits 1 if
                anything is missing or orphaned
  --confirm     the Postgres host this run writes to, as printed in the header
  --batch-size  Memgraph nodes read per query (default ${DEFAULT_COPY_BATCH_SIZE})

Reads GRAPH_DB_* (as the gateway does) and DATABASE_URL from the environment.
See docs/memgraph-memory-copy.md.`;

/** Exit code when the arguments don't allow the run (e.g. a missing --confirm). */
export const USAGE_EXIT_CODE = 2;

export interface CopyCliOptions {
  mode: 'dry-run' | 'apply' | 'verify' | 'help';
  batchSize: number;
  confirmHost: string | null;
}

export function parseCopyCliArgs(argv: string[]): CopyCliOptions {
  const modes = new Set<'dry-run' | 'apply' | 'verify'>();
  let batchSize = DEFAULT_COPY_BATCH_SIZE;
  let confirmHost: string | null = null;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') return { mode: 'help', batchSize, confirmHost };
    else if (arg === '--dry-run') modes.add('dry-run');
    else if (arg === '--apply') modes.add('apply');
    else if (arg === '--verify') modes.add('verify');
    else if (arg.startsWith('--confirm=')) {
      confirmHost = arg.slice('--confirm='.length).trim() || null;
    } else if (arg.startsWith('--batch-size=')) {
      batchSize = Number.parseInt(arg.slice('--batch-size='.length), 10);
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
        throw new Error(`Invalid ${arg}: use 1..10000`);
      }
    } else {
      throw new Error(`Unknown argument ${arg}\n\n${USAGE}`);
    }
  }
  if (modes.size > 1) {
    throw new Error(`Use only one of --dry-run, --apply and --verify\n\n${USAGE}`);
  }
  return { mode: [...modes][0] ?? 'dry-run', batchSize, confirmHost };
}

const UNPARSEABLE = '(unparseable)';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Where a run reads and writes, with no credentials. */
export interface CopyTarget {
  nodeEnv: string;
  postgresHost: string;
  postgresDatabase: string;
  memgraphHost: string;
}

function hostOf(uri: string): string {
  try {
    return new URL(uri).hostname || '(none)';
  } catch {
    return UNPARSEABLE;
  }
}

export function describeCopyTarget(input: {
  databaseUrl: string;
  memgraphUri: string;
  nodeEnv: string | undefined;
}): CopyTarget {
  let postgresHost = UNPARSEABLE;
  let postgresDatabase = UNPARSEABLE;
  try {
    const url = new URL(input.databaseUrl);
    postgresHost = url.hostname || url.searchParams.get('host') || 'localhost';
    postgresDatabase = decodeURIComponent(url.pathname.replace(/^\//, '')) || '(default)';
  } catch {
    // Reported as unparseable; --apply then needs a matching --confirm, which can't match.
  }
  return {
    nodeEnv: input.nodeEnv || '(unset)',
    postgresHost,
    postgresDatabase,
    memgraphHost: hostOf(input.memgraphUri),
  };
}

/**
 * Why `--apply` may not write to this target, or null when it may: a
 * Postgres host other than localhost must be named with --confirm.
 */
export function applyRefusal(target: CopyTarget, confirmHost: string | null): string | null {
  if (target.postgresHost === UNPARSEABLE) {
    return 'DATABASE_URL could not be parsed, so its host cannot be confirmed; nothing was written.';
  }
  if (LOCAL_HOSTS.has(target.postgresHost)) return null;
  if (confirmHost === target.postgresHost) return null;
  return confirmHost
    ? `--confirm=${confirmHost} does not match the Postgres host ${target.postgresHost}; nothing was written.`
    : `Postgres is not on localhost: rerun with --confirm=${target.postgresHost} to write to it.`;
}

function printTarget(target: CopyTarget, mode: CopyCliOptions['mode'], tls: boolean): void {
  console.log(`Mode:     ${mode}${mode === 'apply' ? ' (writes to Postgres)' : ' (read-only)'}`);
  console.log(`NODE_ENV: ${target.nodeEnv}`);
  console.log(`Postgres: host=${target.postgresHost} database=${target.postgresDatabase}`);
  console.log(`Memgraph: host=${target.memgraphHost} (TLS ${tls ? 'on' : 'off'})`);
}

function printVerifyLines(label: string, entries: VerifyUserIds[]): void {
  for (const entry of entries.slice(0, 50)) {
    console.log(
      `${label} user=${entry.userId} count=${entry.count} ids=${entry.legacyIds.join(',')}`,
    );
  }
}

/** Runs the copy CLI; resolves to the process exit code. */
export async function runCopyCli(argv: string[]): Promise<number> {
  const options = parseCopyCliArgs(argv);
  if (options.mode === 'help') {
    console.log(USAGE);
    return 0;
  }

  loadEnv();
  const graphConfig = resolveGraphDbConfig((key) => process.env[key]);
  if (!graphConfig) throw new Error('Memgraph is not configured: set GRAPH_DB_URI');
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set');

  const target = describeCopyTarget({
    databaseUrl,
    memgraphUri: graphConfig.uri,
    nodeEnv: process.env.NODE_ENV,
  });
  printTarget(target, options.mode, Boolean(graphConfig.caCert));
  if (options.mode === 'apply') {
    const refusal = applyRefusal(target, options.confirmHost);
    if (refusal) {
      console.error(refusal);
      return USAGE_EXIT_CODE;
    }
  }

  const driver = neo4j.driver(
    graphConfig.uri,
    graphDbAuthToken(graphConfig),
    graphDbDriverConfig(graphConfig),
  );
  const pool = new Pool({ ...createDatabasePoolConfig(databaseUrl), max: 2 });
  const db = drizzle(pool, { schema });
  const store = new DrizzleUserMemoryStore(() => db);
  const session = driver.session({ defaultAccessMode: neo4j.session.READ });

  try {
    await driver.verifyConnectivity();

    if (options.mode === 'verify') {
      const result = await verifyMemgraphCopy({
        session,
        target: store,
        batchSize: options.batchSize,
      });
      console.log(
        JSON.stringify(
          {
            mode: 'verify',
            ...result,
            missing: result.missing.reduce((sum, entry) => sum + entry.count, 0),
            orphaned: result.orphaned.reduce((sum, entry) => sum + entry.count, 0),
          },
          null,
          2,
        ),
      );
      printVerifyLines('MISSING', result.missing);
      printVerifyLines('ORPHANED', result.orphaned);
      if (result.missing.length > 0 || result.orphaned.length > 0) {
        console.error(
          `Verify failed: ${result.missing.length} user(s) with missing memories, ` +
            `${result.orphaned.length} user(s) with orphaned memories.`,
        );
        return 1;
      }
      console.log(
        `Verify passed: ${result.users} users, ${result.memgraphEligible} memories ` +
          `(${result.present} in Postgres, ${result.tombstoned} removed since the copy).`,
      );
      return 0;
    }

    const stats = await copyMemgraphMemories({
      session,
      target: store,
      dryRun: options.mode === 'dry-run',
      batchSize: options.batchSize,
    });
    console.log(
      JSON.stringify(
        { mode: options.mode, ...stats, usersOverCap: stats.usersOverCap.length },
        null,
        2,
      ),
    );
    for (const entry of stats.usersOverCap.slice(0, 50)) {
      console.log(
        `OVER_CAP user=${entry.userId} ${options.mode === 'apply' ? 'removed' : 'would_remove'}=${entry.removed}`,
      );
    }
    return 0;
  } finally {
    await session.close().catch(() => undefined);
    await driver.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
