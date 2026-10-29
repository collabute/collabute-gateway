import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Copies Flow's memories from Memgraph into Postgres (`user_memories`).
 * Idempotent and re-runnable: memories removed from Postgres after a copy
 * are tombstoned and never copied again. A dry run (the default) writes
 * nothing; `--apply` writes (with `--confirm=<postgres host>` unless it is
 * localhost) and then prunes copied rows whose Memgraph node is gone;
 * `--prune-orphans` only prunes; `--verify` compares id sets per user and
 * exits 1 on any gap.
 * How to run it on DEV and PROD: docs/memgraph-memory-copy.md.
 *
 *   tsx scripts/copy-memgraph-memories.ts
 *   tsx scripts/copy-memgraph-memories.ts --apply --confirm=<postgres host>
 *   tsx scripts/copy-memgraph-memories.ts --verify
 *
 * The logic lives in src/intelligence/user-memory/ (unit-tested there). The
 * gateway image ships `dist/` but not `src/`, so this loads the TypeScript
 * source in a checkout and the compiled build inside the container.
 */

const ENTRY = 'intelligence/user-memory/memgraph-memory-copy.cli';

async function main(): Promise<number> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = path.join(root, 'src', `${ENTRY}.ts`);
  const compiled = path.join(root, 'dist', `${ENTRY}.js`);
  const entry = existsSync(source) ? source : compiled;
  if (!existsSync(entry)) {
    throw new Error(`Neither ${source} nor ${compiled} exists; run pnpm run build first.`);
  }

  const cli = (await import(pathToFileURL(entry).href)) as {
    runCopyCli: (argv: string[]) => Promise<number>;
  };
  return cli.runCopyCli(process.argv.slice(2));
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
