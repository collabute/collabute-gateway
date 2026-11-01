import neo4j from 'neo4j-driver';
import { Pool } from 'pg';
import { parse as parseConnectionString } from 'pg-connection-string';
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
  pruneLegacyOrphans,
  verifyMemgraphCopy,
  type VerifyUserIds,
} from './memgraph-memory-copy';
import { DrizzleUserMemoryStore } from './user-memory.repository';

const USAGE = `Copy Flow's memories from Memgraph into Postgres (user_memories).

Usage: tsx scripts/copy-memgraph-memories.ts
         [--dry-run | --apply | --verify | --prune-orphans]
         [--confirm=<postgres host>] [--confirm-memgraph=<memgraph host>]
         [--max-prune=N] [--batch-size=N]

  --dry-run           (default) read both stores and print what a copy would
                      do, including users over the 500-memory cap and copied
                      rows whose Memgraph node is gone; writes nothing
  --apply             copy every AgentMemory node not copied or tombstoned
                      yet, keep each user at the cap, then prune the rows this
                      run inserted whose Memgraph node is gone by the end.
                      Needs --confirm and --confirm-memgraph off localhost
  --verify            compare Memgraph and Postgres id sets per user; exits 1
                      if anything is missing or orphaned
  --prune-orphans     only delete (and tombstone) copied rows untouched since
                      the copy whose Memgraph node is gone. Needs the same
                      confirmations as --apply
  --confirm           the Postgres host this run writes to, as printed in the header
  --confirm-memgraph  the Memgraph host the run reads, as printed in the header
  --max-prune         allow pruning up to N orphans when that is more than
                      max(50, 2% of the copied rows checked)
  --batch-size        Memgraph nodes read per query (default ${DEFAULT_COPY_BATCH_SIZE})

Reads GRAPH_DB_* (as the gateway does) and DATABASE_URL (with the PGHOST,
PGPORT and PGDATABASE fallbacks node-postgres uses) from the environment.
See docs/memgraph-memory-copy.md.`;

/** Exit code when the arguments don't allow the run (e.g. a missing --confirm). */
export const USAGE_EXIT_CODE = 2;

type CopyMode = 'dry-run' | 'apply' | 'verify' | 'prune-orphans';

export interface CopyCliOptions {
  mode: CopyMode | 'help';
  batchSize: number;
  confirmHost: string | null;
  confirmMemgraphHost: string | null;
  maxPrune: number | null;
}

export function parseCopyCliArgs(argv: string[]): CopyCliOptions {
  const modes = new Set<CopyMode>();
  let batchSize = DEFAULT_COPY_BATCH_SIZE;
  let confirmHost: string | null = null;
  let confirmMemgraphHost: string | null = null;
  let maxPrune: number | null = null;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') {
      return { mode: 'help', batchSize, confirmHost, confirmMemgraphHost, maxPrune };
    } else if (arg === '--dry-run') modes.add('dry-run');
    else if (arg === '--apply') modes.add('apply');
    else if (arg === '--verify') modes.add('verify');
    else if (arg === '--prune-orphans') modes.add('prune-orphans');
    else if (arg.startsWith('--confirm=')) {
      confirmHost = arg.slice('--confirm='.length).trim() || null;
    } else if (arg.startsWith('--confirm-memgraph=')) {
      confirmMemgraphHost = arg.slice('--confirm-memgraph='.length).trim() || null;
    } else if (arg.startsWith('--max-prune=')) {
      const raw = arg.slice('--max-prune='.length);
      maxPrune = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
      if (!Number.isSafeInteger(maxPrune)) throw new Error(`Invalid ${arg}: use a whole number`);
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
    throw new Error(`Use only one of --dry-run, --apply, --verify and --prune-orphans\n\n${USAGE}`);
  }
  return {
    mode: [...modes][0] ?? 'dry-run',
    batchSize,
    confirmHost,
    confirmMemgraphHost,
    maxPrune,
  };
}

const UNPARSEABLE = '(unparseable)';
const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

/** Where a run reads and writes, with no credentials. */
export interface CopyTarget {
  nodeEnv: string;
  postgresHost: string;
  postgresPort: string;
  postgresDatabase: string;
  memgraphHost: string;
}

/** Modes that write to Postgres, and so need --confirm and --confirm-memgraph off localhost. */
export function writesToPostgres(mode: CopyCliOptions['mode']): boolean {
  return mode === 'apply' || mode === 'prune-orphans';
}

function hostOf(uri: string): string {
  try {
    return new URL(uri).hostname || '(none)';
  } catch {
    return UNPARSEABLE;
  }
}

/**
 * Resolves the Postgres host, port and database the way node-postgres does:
 * the connection string (pg-connection-string, so `?host=` and socket forms
 * count), then PGHOST / PGPORT / PGDATABASE, then its defaults.
 */
export function describeCopyTarget(input: {
  databaseUrl: string;
  memgraphUri: string;
  nodeEnv: string | undefined;
  env?: Record<string, string | undefined>;
}): CopyTarget {
  const env = input.env ?? process.env;
  let postgresHost = UNPARSEABLE;
  let postgresPort = UNPARSEABLE;
  let postgresDatabase = UNPARSEABLE;
  try {
    const parsed = parseConnectionString(input.databaseUrl);
    postgresHost = parsed.host || env.PGHOST || 'localhost';
    postgresPort = parsed.port || env.PGPORT || '5432';
    postgresDatabase =
      parsed.database || env.PGDATABASE || parsed.user || env.PGUSER || '(default)';
  } catch {
    // Reported as unparseable; writing then needs a matching --confirm, which can't match.
  }
  return {
    nodeEnv: input.nodeEnv || '(unset)',
    postgresHost,
    postgresPort,
    postgresDatabase,
    memgraphHost: hostOf(input.memgraphUri),
  };
}

/**
 * Why a writing run may not write to this target, or null when it may: a
 * Postgres host other than localhost (or a local socket) must be named with
 * --confirm. Host names compare case-insensitively.
 */
export function applyRefusal(target: CopyTarget, confirmHost: string | null): string | null {
  if (target.postgresHost === UNPARSEABLE) {
    return 'DATABASE_URL could not be parsed, so its host cannot be confirmed; nothing was written.';
  }
  const host = target.postgresHost.toLowerCase();
  if (LOCAL_HOSTS.has(host) || host.startsWith('/')) return null;
  if (confirmHost?.toLowerCase() === host) return null;
  return confirmHost
    ? `--confirm=${confirmHost} does not match the Postgres host ${target.postgresHost}; nothing was written.`
    : `Postgres is not on localhost: rerun with --confirm=${target.postgresHost} to write to it.`;
}

/**
 * Why a writing run may not trust this Memgraph, or null when it may: what
 * the copy and the prune write depends on what Memgraph holds, so a host
 * other than localhost must be named with --confirm-memgraph. Host names
 * compare case-insensitively.
 */
export function memgraphRefusal(target: CopyTarget, confirmHost: string | null): string | null {
  if (target.memgraphHost === UNPARSEABLE) {
    return 'GRAPH_DB_URI could not be parsed, so its host cannot be confirmed; nothing was written.';
  }
  const host = target.memgraphHost.toLowerCase();
  if (LOCAL_HOSTS.has(host)) return null;
  if (confirmHost?.toLowerCase() === host) return null;
  return confirmHost
    ? `--confirm-memgraph=${confirmHost} does not match the Memgraph host ${target.memgraphHost}; nothing was written.`
    : `Memgraph is not on localhost: rerun with --confirm-memgraph=${target.memgraphHost} to write based on it.`;
}

function printTarget(target: CopyTarget, mode: CopyCliOptions['mode'], tls: boolean): void {
  console.log(
    `Mode:     ${mode}${writesToPostgres(mode) ? ' (writes to Postgres)' : ' (read-only)'}`,
  );
  console.log(`NODE_ENV: ${target.nodeEnv}`);
  console.log(
    `Postgres: host=${target.postgresHost} port=${target.postgresPort} database=${target.postgresDatabase}`,
  );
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
  if (writesToPostgres(options.mode)) {
    const refusal =
      applyRefusal(target, options.confirmHost) ??
      memgraphRefusal(target, options.confirmMemgraphHost);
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

    if (options.mode === 'prune-orphans') {
      const result = await pruneLegacyOrphans({
        session,
        target: store,
        batchSize: options.batchSize,
        maxPrune: options.maxPrune,
      });
      console.log(
        JSON.stringify(
          {
            mode: options.mode,
            checked: result.checked,
            orphaned: result.orphaned.reduce((sum, entry) => sum + entry.count, 0),
            pruned: result.pruned,
            users: result.orphaned.length,
            refusal: result.refusal,
          },
          null,
          2,
        ),
      );
      printVerifyLines('PRUNED', result.prunedIds);
      printVerifyLines('ORPHANED', result.kept);
      if (result.refusal) {
        console.error(result.refusal);
        return 1;
      }
      return 0;
    }

    const stats = await copyMemgraphMemories({
      session,
      target: store,
      dryRun: options.mode === 'dry-run',
      batchSize: options.batchSize,
      maxPrune: options.maxPrune,
    });
    const { orphansPrunedIds, orphansKept, ...summary } = stats;
    console.log(
      JSON.stringify(
        {
          mode: options.mode,
          ...summary,
          usersOverCap: stats.usersOverCap.length,
          orphans: stats.orphans.reduce((sum, entry) => sum + entry.count, 0),
          standingOrphans: stats.standingOrphans.reduce((sum, entry) => sum + entry.count, 0),
        },
        null,
        2,
      ),
    );
    for (const entry of stats.usersOverCap.slice(0, 50)) {
      console.log(
        `OVER_CAP user=${entry.userId} ${options.mode === 'apply' ? 'removed' : 'would_remove'}=${entry.removed}`,
      );
    }
    printVerifyLines('PRUNED', orphansPrunedIds);
    printVerifyLines('ORPHANED', orphansKept);
    printVerifyLines('ORPHANED', stats.standingOrphans);
    if (stats.refusal) {
      console.error(stats.refusal);
      // A dry run only reports what --apply would do.
      return options.mode === 'apply' ? 1 : 0;
    }
    return 0;
  } finally {
    await session.close().catch(() => undefined);
    await driver.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
