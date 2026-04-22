import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

function wrapForeignKeyConstraint(statement: string): string {
  const normalized = statement.trim();
  const match = normalized.match(
    /^ALTER TABLE\s+"([^"]+)"\s+ADD CONSTRAINT\s+"([^"]+)"\s+FOREIGN KEY\s+\(([^)]+)\)\s+REFERENCES\s+"([^"]+)"\."([^"]+)"\(([^)]+)\)([^;]*);$/i,
  );

  if (!match) return statement;

  const [, tableName, constraintName, localColumns, refSchema, refTable, refColumns, suffix = ''] =
    match;

  return [
    'DO $$',
    'BEGIN',
    '  IF NOT EXISTS (',
    '    SELECT 1',
    '    FROM pg_constraint',
    `    WHERE conname = '${constraintName}'`,
    '  ) THEN',
    `    ALTER TABLE "${tableName}"`,
    `      ADD CONSTRAINT "${constraintName}"`,
    `      FOREIGN KEY (${localColumns}) REFERENCES "${refSchema}"."${refTable}"(${refColumns})${suffix};`,
    '  END IF;',
    'END $$;',
  ].join('\n');
}

function collapseNestedForeignKeyBlocks(sql: string): string {
  const parts = sql.split(/(-->\s*statement-breakpoint\s*\n?)/g);

  for (let i = 0; i < parts.length; i += 2) {
    const statement = parts[i] ?? '';
    const doCount = statement.match(/DO \$\$/g)?.length ?? 0;

    if (doCount < 2) {
      continue;
    }

    const alterMatch = statement.match(
      /ALTER TABLE\s+"[^"]+"\s+ADD CONSTRAINT\s+"[^"]+"\s+FOREIGN KEY\s+\([^)]+\)\s+REFERENCES\s+"[^"]+"\."[^"]+"\([^)]+\)[^;]*;/m,
    );

    if (!alterMatch) {
      continue;
    }

    parts[i] = `${wrapForeignKeyConstraint(alterMatch[0])}\n`;
  }

  return parts.join('');
}

function makeIdempotent(sql: string): string {
  let next = sql;

  // First, normalize any previously double-wrapped FK DO blocks.
  next = collapseNestedForeignKeyBlocks(next);

  // CREATE TABLE "x" -> CREATE TABLE IF NOT EXISTS "x"
  next = next.replace(
    /^CREATE TABLE(?!\s+IF NOT EXISTS)\s+/gim,
    'CREATE TABLE IF NOT EXISTS ',
  );

  // CREATE [UNIQUE] INDEX "x" -> CREATE [UNIQUE] INDEX IF NOT EXISTS "x"
  next = next.replace(
    /^CREATE\s+(UNIQUE\s+)?INDEX(?!\s+IF NOT EXISTS)\s+/gim,
    (_full, uniqueGroup: string | undefined) =>
      `CREATE ${uniqueGroup ?? ''}INDEX IF NOT EXISTS `,
  );

  // ALTER TABLE "x" ADD COLUMN "y" -> ALTER TABLE "x" ADD COLUMN IF NOT EXISTS "y"
  next = next.replace(
    /^ALTER TABLE\s+"([^"]+)"\s+ADD COLUMN(?!\s+IF NOT EXISTS)\s+/gim,
    'ALTER TABLE "$1" ADD COLUMN IF NOT EXISTS ',
  );

  // Wrap only top-level FK statements emitted directly by drizzle.
  // Drizzle writes `;--> statement-breakpoint` on the same line, so we do
  // not anchor to end-of-line — we stop at the first `;`.
  next = next.replace(
    /^ALTER TABLE\s+"[^"]+"\s+ADD CONSTRAINT\s+"[^"]+"\s+FOREIGN KEY\s+\([^)]+\)\s+REFERENCES\s+"[^"]+"\."[^"]+"\([^)]+\)[^;]*;/gim,
    (statement) => wrapForeignKeyConstraint(statement),
  );

  return next;
}

function getRepoRoot(): string {
  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(scriptDir, '..');
}

async function run(): Promise<void> {
  const repoRoot = getRepoRoot();
  const drizzleDir = path.join(repoRoot, 'drizzle');

  let entries: string[] = [];
  try {
    entries = await fs.readdir(drizzleDir);
  } catch (error) {
    console.warn(`[idempotent] No drizzle directory found at ${drizzleDir}: ${String(error)}`);
    return;
  }

  const migrationFiles = entries
    .filter((name) => name.endsWith('.sql'))
    .sort((a, b) => a.localeCompare(b));

  if (migrationFiles.length === 0) {
    console.log('[idempotent] No SQL migrations found. Nothing to rewrite.');
    return;
  }

  let changed = 0;

  for (const fileName of migrationFiles) {
    const fullPath = path.join(drizzleDir, fileName);
    const original = await fs.readFile(fullPath, 'utf8');
    const rewritten = makeIdempotent(original);

    if (rewritten !== original) {
      await fs.writeFile(fullPath, rewritten, 'utf8');
      changed += 1;
      console.log(`[idempotent] Rewrote ${fileName}`);
    }
  }

  if (changed === 0) {
    console.log('[idempotent] All migrations already idempotent.');
  } else {
    console.log(`[idempotent] Updated ${changed} migration file(s).`);
  }
}

run().catch((error) => {
  console.error('[idempotent] Failed to rewrite migrations:', error);
  process.exit(1);
});
