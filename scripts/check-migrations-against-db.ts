import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';

type GuardMode = 'pre' | 'post';

export interface JournalEntry {
  idx: number;
  when: number;
  tag: string;
  breakpoints: boolean;
}

export interface LocalMigration {
  idx: number;
  when: number;
  tag: string;
  filePath: string;
  hash: string;
}

export interface DbMigration {
  id: number;
  hash: string;
  createdAt: number;
}

interface GuardResult {
  ok: boolean;
  errors: string[];
  warnings: string[];
}

interface GuardOptions {
  mode: GuardMode;
  migrationsFolder?: string;
  strictHashAfter?: number;
}

const DEFAULT_MIGRATIONS_FOLDER = './drizzle';
const MIGRATIONS_TABLE_MISSING = '42P01';
const LEGACY_HASH_DRIFT_BASELINE_CREATED_AT = 1777988603812;
const MIGRATION_HASH_STRICT_AFTER = Number(
  process.env.MIGRATION_HASH_STRICT_AFTER ?? LEGACY_HASH_DRIFT_BASELINE_CREATED_AT,
);

export function loadLocalMigrations(
  migrationsFolder = DEFAULT_MIGRATIONS_FOLDER,
): LocalMigration[] {
  const journalPath = path.join(migrationsFolder, 'meta', '_journal.json');
  if (!fs.existsSync(journalPath)) {
    throw new Error(`Missing Drizzle journal at ${journalPath}`);
  }

  const parsed = JSON.parse(fs.readFileSync(journalPath, 'utf8')) as {
    entries?: JournalEntry[];
  };
  if (!Array.isArray(parsed.entries)) {
    throw new Error(`Invalid Drizzle journal: ${journalPath}`);
  }

  return parsed.entries.map((entry) => {
    const filePath = path.join(migrationsFolder, `${entry.tag}.sql`);
    if (!fs.existsSync(filePath)) {
      throw new Error(`Missing migration SQL file for ${entry.tag}: ${filePath}`);
    }

    const sql = fs.readFileSync(filePath, 'utf8');
    return {
      idx: entry.idx,
      when: entry.when,
      tag: entry.tag,
      filePath,
      hash: crypto.createHash('sha256').update(sql).digest('hex'),
    };
  });
}

export async function fetchDbMigrations(sql: postgres.Sql): Promise<DbMigration[]> {
  try {
    const rows = await sql<
      {
        id: number;
        hash: string;
        created_at: string | number;
      }[]
    >`
      SELECT id, hash, created_at
      FROM public.__drizzle_migrations
      ORDER BY created_at ASC, id ASC
    `;

    return rows.map((row) => ({
      id: Number(row.id),
      hash: row.hash,
      createdAt: Number(row.created_at),
    }));
  } catch (error) {
    if (getPgCode(error) === MIGRATIONS_TABLE_MISSING) {
      return [];
    }

    throw error;
  }
}

export function analyzeMigrationState(
  localMigrations: LocalMigration[],
  dbMigrations: DbMigration[],
  mode: GuardMode,
  strictHashAfter = LEGACY_HASH_DRIFT_BASELINE_CREATED_AT,
): GuardResult {
  const errors = [
    ...findDuplicateLocalValues(localMigrations, 'when'),
    ...findDuplicateLocalValues(localMigrations, 'tag'),
    ...findDuplicateDbCreatedAt(dbMigrations),
  ];
  const warnings: string[] = [];

  const dbByCreatedAt = new Map<number, DbMigration>();
  for (const dbMigration of dbMigrations) {
    if (!dbByCreatedAt.has(dbMigration.createdAt)) {
      dbByCreatedAt.set(dbMigration.createdAt, dbMigration);
    }
  }

  const dbHead = dbMigrations.reduce<number | null>(
    (head, migration) =>
      head === null ? migration.createdAt : Math.max(head, migration.createdAt),
    null,
  );

  for (const local of localMigrations) {
    const recorded = dbByCreatedAt.get(local.when);

    if (recorded && recorded.hash !== local.hash) {
      const message = `${local.tag} has hash ${local.hash}, but DB recorded ${recorded.hash} for created_at ${local.when}.`;
      if (local.when > strictHashAfter) {
        errors.push(message);
      } else {
        warnings.push(`Legacy migration hash drift: ${message}`);
      }
      continue;
    }

    if (!recorded && mode === 'post') {
      errors.push(`${local.tag} was not recorded after migration completed.`);
      continue;
    }

    if (!recorded && dbHead !== null && local.when <= dbHead) {
      errors.push(
        `${local.tag} is older than current DB head (${dbHead}) but not recorded. Create a new forward migration or repair intentionally.`,
      );
    }
  }

  return { ok: errors.length === 0, errors, warnings };
}

export async function runMigrationGuard(sql: postgres.Sql, options: GuardOptions): Promise<void> {
  const migrationsFolder = options.migrationsFolder ?? DEFAULT_MIGRATIONS_FOLDER;
  const localMigrations = loadLocalMigrations(migrationsFolder);
  const dbMigrations = await fetchDbMigrations(sql);
  const result = analyzeMigrationState(
    localMigrations,
    dbMigrations,
    options.mode,
    options.strictHashAfter ?? MIGRATION_HASH_STRICT_AFTER,
  );

  for (const warning of result.warnings) {
    console.warn(`[migration-guard] warning: ${warning}`);
  }

  if (!result.ok) {
    const heading =
      options.mode === 'post' ? 'Post-migration verification failed' : 'Migration preflight failed';
    throw new Error(`${heading}:\n${result.errors.map((error) => `- ${error}`).join('\n')}`);
  }
}

function findDuplicateLocalValues(migrations: LocalMigration[], field: 'when' | 'tag'): string[] {
  const counts = new Map<string | number, number>();
  for (const migration of migrations) {
    counts.set(migration[field], (counts.get(migration[field]) ?? 0) + 1);
  }

  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([value]) => `Duplicate local migration ${field}: ${value}.`);
}

function findDuplicateDbCreatedAt(dbMigrations: DbMigration[]): string[] {
  const counts = new Map<number, number>();
  for (const migration of dbMigrations) {
    counts.set(migration.createdAt, (counts.get(migration.createdAt) ?? 0) + 1);
  }

  return [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([createdAt]) => `Duplicate DB migration created_at: ${createdAt}.`);
}

function getPgCode(error: unknown): string | undefined {
  let current: unknown = error;
  while (current) {
    const err = current as { code?: unknown; cause?: unknown };
    if (typeof err.code === 'string') return err.code;
    current = err.cause;
  }
  return undefined;
}

function parseMode(args: string[]): GuardMode {
  const modeArg = args.find((arg) => arg.startsWith('--mode='));
  if (!modeArg) return 'pre';

  const mode = modeArg.slice('--mode='.length);
  if (mode === 'pre' || mode === 'post') return mode;

  throw new Error(`Invalid --mode=${mode}. Expected "pre" or "post".`);
}

if (import.meta.main) {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    console.error('DATABASE_URL environment variable is required');
    process.exit(1);
  }

  const sql = postgres(databaseUrl, { max: 1, connect_timeout: 10 });
  const mode = parseMode(process.argv.slice(2));

  runMigrationGuard(sql, { mode })
    .then(async () => {
      console.log(`Migration ${mode} guard passed.`);
      await sql.end();
    })
    .catch(async (error) => {
      console.error(error instanceof Error ? error.message : error);
      await sql.end();
      process.exit(1);
    });
}
