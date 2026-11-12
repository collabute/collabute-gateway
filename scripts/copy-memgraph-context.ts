import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Copies org memory that lived only in Memgraph into Postgres: uploaded
 * documents and their sections, document chat settings, company brain
 * sources and chunks, decisions, blockers, decision requests and
 * organization context. Rows already in Postgres are left alone, so it can be
 * re-run. A dry run (the default) only counts; `--apply` writes (with
 * `--confirm=<postgres host>` and `--confirm-memgraph=<memgraph host>` unless
 * they are localhost); `--verify` exits 1 if any node has no row.
 *
 *   tsx scripts/copy-memgraph-context.ts
 *   tsx scripts/copy-memgraph-context.ts --apply --confirm=<postgres host> --confirm-memgraph=<memgraph host>
 *   tsx scripts/copy-memgraph-context.ts --verify
 *
 * Like copy-memgraph-memories.ts, it loads the TypeScript source in a checkout
 * and the compiled build inside the gateway container.
 */

const ENTRY = "intelligence/user-memory/memgraph-context-copy.cli";

async function main(): Promise<number> {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const source = path.join(root, "src", `${ENTRY}.ts`);
  const compiled = path.join(root, "dist", `${ENTRY}.js`);
  const entry = existsSync(source) ? source : compiled;
  if (!existsSync(entry)) {
    throw new Error(
      `Neither ${source} nor ${compiled} exists; run pnpm run build first.`,
    );
  }

  const cli = (await import(pathToFileURL(entry).href)) as {
    runContextCopyCli: (argv: string[]) => Promise<number>;
  };
  return cli.runContextCopyCli(process.argv.slice(2));
}

main()
  .then((code) => process.exit(code))
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
