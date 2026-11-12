import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Embeds Flow's memories that have no embedding yet (`user_memories.embedding`
 * is null): rows written before the column existed, or whose embedding call
 * failed. Idempotent and re-runnable. A dry run (the default) only counts;
 * `--apply` embeds and writes, with `--confirm=<postgres host>` unless it is
 * localhost.
 *
 *   tsx scripts/backfill-user-memory-embeddings.ts
 *   tsx scripts/backfill-user-memory-embeddings.ts --apply --confirm=<postgres host>
 *
 * The logic lives in src/intelligence/user-memory/ (unit-tested there). The
 * gateway image ships `dist/` but not `src/`, so this loads the TypeScript
 * source in a checkout and the compiled build inside the container.
 */

const ENTRY = 'intelligence/user-memory/memory-embedding-backfill.cli';

async function main(): Promise<number> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const source = path.join(root, 'src', `${ENTRY}.ts`);
  const compiled = path.join(root, 'dist', `${ENTRY}.js`);
  const entry = existsSync(source) ? source : compiled;
  if (!existsSync(entry)) {
    throw new Error(`Neither ${source} nor ${compiled} exists; run pnpm run build first.`);
  }

  const cli = (await import(pathToFileURL(entry).href)) as {
    runBackfillCli: (argv: string[]) => Promise<number>;
  };
  return cli.runBackfillCli(process.argv.slice(2));
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
