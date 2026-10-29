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
} from './memgraph-memory-copy';
import { DrizzleUserMemoryStore } from './user-memory.repository';

const USAGE = `Copy Flow's memories from Memgraph into Postgres (user_memories).

Usage: tsx scripts/copy-memgraph-memories.ts [--dry-run | --verify] [--batch-size=N]

  (no flag)     copy every AgentMemory node not copied yet
  --dry-run     read both stores and print what a copy would do; writes nothing
  --verify      compare memories per user between Memgraph and Postgres;
                exits 1 on any mismatch
  --batch-size  Memgraph nodes read per query (default ${DEFAULT_COPY_BATCH_SIZE})

Reads GRAPH_DB_* (as the gateway does) and DATABASE_URL from the environment.
See docs/memgraph-memory-copy.md.`;

export interface CopyCliOptions {
  mode: 'copy' | 'dry-run' | 'verify' | 'help';
  batchSize: number;
}

export function parseCopyCliArgs(argv: string[]): CopyCliOptions {
  let mode: CopyCliOptions['mode'] = 'copy';
  let batchSize = DEFAULT_COPY_BATCH_SIZE;
  for (const arg of argv) {
    if (arg === '--help' || arg === '-h') return { mode: 'help', batchSize };
    else if (arg === '--dry-run') mode = mode === 'verify' ? mode : 'dry-run';
    else if (arg === '--verify') mode = 'verify';
    else if (arg.startsWith('--batch-size=')) {
      batchSize = Number.parseInt(arg.slice('--batch-size='.length), 10);
      if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 10_000) {
        throw new Error(`Invalid ${arg}: use 1..10000`);
      }
    } else {
      throw new Error(`Unknown argument ${arg}\n\n${USAGE}`);
    }
  }
  return { mode, batchSize };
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

  const driver = neo4j.driver(
    graphConfig.uri,
    graphDbAuthToken(graphConfig),
    graphDbDriverConfig(graphConfig),
  );
  const pool = new Pool({ ...createDatabasePoolConfig(databaseUrl), max: 2 });
  const db = drizzle(pool, { schema });
  const target = new DrizzleUserMemoryStore(() => db);
  const session = driver.session({ defaultAccessMode: neo4j.session.READ });

  try {
    await driver.verifyConnectivity();
    console.log(`Memgraph: ${graphConfig.uri} (TLS ${graphConfig.caCert ? 'on' : 'off'})`);

    if (options.mode === 'verify') {
      const result = await verifyMemgraphCopy({ session, target, batchSize: options.batchSize });
      console.log(
        JSON.stringify(
          { mode: 'verify', ...result, mismatches: result.mismatches.length },
          null,
          2,
        ),
      );
      for (const mismatch of result.mismatches.slice(0, 50)) {
        console.log(
          `MISMATCH user=${mismatch.userId} memgraph=${mismatch.memgraph} postgres=${mismatch.postgres}`,
        );
      }
      if (result.mismatches.length > 0) {
        console.error(`Verify failed: ${result.mismatches.length} user(s) differ.`);
        return 1;
      }
      console.log(`Verify passed: ${result.users} users, ${result.memgraphTotal} memories match.`);
      return 0;
    }

    const stats = await copyMemgraphMemories({
      session,
      target,
      dryRun: options.mode === 'dry-run',
      batchSize: options.batchSize,
    });
    console.log(JSON.stringify({ mode: options.mode, ...stats }, null, 2));
    return 0;
  } finally {
    await session.close().catch(() => undefined);
    await driver.close().catch(() => undefined);
    await pool.end().catch(() => undefined);
  }
}
