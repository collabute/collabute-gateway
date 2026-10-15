import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import postgres from 'postgres';
import type { GuardSql } from './pg-sql-adapter';
import { isEntrypoint } from './is-entrypoint';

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
  requireReadOnlyAuditConnection?: boolean;
  auditDatabaseUrl?: string;
  writeDatabaseUrl?: string;
}

interface GuardDatabaseUrlResolution {
  databaseUrl: string;
  source: 'audit' | 'write';
  requireAuditUrl: boolean;
}

const DEFAULT_MIGRATIONS_FOLDER = './drizzle';
const MIGRATIONS_TABLE_MISSING = '42P01';
const LEGACY_HASH_DRIFT_BASELINE_CREATED_AT = 1777988603812;
// 0055_goofy_mach_iv (created_at 1780679582871) was amended AFTER it had already been
// applied to the develop DB: the original added calendar_events.external_event_id as
// NOT NULL with no default and dropped google_event_id/google_calendar_id without a
// backfill, which would abort (and lose data) on the populated prod table. The rewrite
// adds the columns nullable, backfills from the google_* columns, then enforces NOT NULL,
// and keeps google_* as nullable. That legitimately changes 0055's content hash, so drift
// at/below its timestamp is a tolerated warning; migrations after it (0056+) stay strict.
const AMENDED_MIGRATION_BASELINE_CREATED_AT = 1780679582871;
const MIGRATION_HASH_STRICT_AFTER = Number(
  process.env.MIGRATION_HASH_STRICT_AFTER ?? AMENDED_MIGRATION_BASELINE_CREATED_AT,
);

// DEV originally published browser-speaker schema and provider timestamps together in
// 0094, while PROD published the same changes as 0093 + 0094. Both histories are
// immutable and already applied. The production journal is canonical after the branch
// reconciliation, and this equivalence lets DEV recognize the two split migrations as
// satisfied by its combined migration without weakening checks for any other hash.
const MIGRATION_HASH_EQUIVALENCES = new Map<string, string[]>([
  [
    '7ce12e91c51aa45cf6e433da9d6071e27941675ff15e66004621bf9820488b5d',
    ['560dfe126f15066be45d2b3c01178d27eb17cb892653f8c1cad5556f79b7fdb0'],
  ],
  [
    '2a8f1e925f5817064ed47322c23ee366b6bdfebf15217b5c925a4c0672c86411',
    ['560dfe126f15066be45d2b3c01178d27eb17cb892653f8c1cad5556f79b7fdb0'],
  ],
]);
const AUDIT_SECRET_NAMES = 'DATABASE_AUDIT_URL or PROD_DATABASE_AUDIT_URL';
const MIGRATION_SECRET_NAME = 'MIGRATION_DATABASE_URL';

export function resolveMigrationDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const migrationDatabaseUrl = env.MIGRATION_DATABASE_URL ?? env.DATABASE_URL;

  if (!migrationDatabaseUrl) {
    throw new Error(`${MIGRATION_SECRET_NAME} or DATABASE_URL environment variable is required`);
  }

  return migrationDatabaseUrl;
}

/**
 * The migrator serialises replicas with a session-level advisory lock, which a
 * transaction pooler (Neon `-pooler` hosts, PgBouncer) silently breaks: every
 * statement may land on a different backend, so two replicas can both "acquire"
 * the lock and record the same migration twice.
 */
export function assertDirectMigrationConnection(databaseUrl: string): void {
  const host = new URL(databaseUrl).hostname;
  if (/-pooler\./i.test(host)) {
    throw new Error(
      `${MIGRATION_SECRET_NAME} must use the direct database endpoint, not the pooler (${host}). Advisory locks are not exclusive through a transaction pooler.`,
    );
  }
}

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

export async function fetchDbMigrations(sql: GuardSql): Promise<DbMigration[]> {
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
  ];
  const warnings: string[] = [];

  // Duplicate ledger rows must not block the preflight, otherwise a forward
  // repair migration could never run; they still fail the post-migration check.
  const duplicateDbRows = findDuplicateDbCreatedAt(dbMigrations);
  if (mode === 'post') {
    errors.push(...duplicateDbRows);
  } else {
    warnings.push(...duplicateDbRows.map((message) => `${message} Expecting a repair migration.`));
  }

  const dbByCreatedAt = new Map<number, DbMigration>();
  const dbByHash = new Map<string, DbMigration>();
  for (const dbMigration of dbMigrations) {
    if (!dbByCreatedAt.has(dbMigration.createdAt)) {
      dbByCreatedAt.set(dbMigration.createdAt, dbMigration);
    }
    if (!dbByHash.has(dbMigration.hash)) {
      dbByHash.set(dbMigration.hash, dbMigration);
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

    const equivalentRecord = recorded ? null : dbByHash.get(local.hash);
    if (equivalentRecord) {
      warnings.push(
        `${local.tag} has hash ${local.hash} recorded at created_at ${equivalentRecord.createdAt} instead of ${local.when}. Treating it as an equivalent migration record.`,
      );
      continue;
    }

    const equivalentDatabaseHashes = recorded
      ? undefined
      : MIGRATION_HASH_EQUIVALENCES.get(local.hash);
    const equivalentDatabaseHash = equivalentDatabaseHashes?.find((hash) => dbByHash.has(hash));
    if (equivalentDatabaseHash) {
      warnings.push(
        `${local.tag} has split migration hash ${local.hash}, satisfied by recorded combined migration hash ${equivalentDatabaseHash}.`,
      );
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

export async function runMigrationGuard(sql: GuardSql, options: GuardOptions): Promise<void> {
  if (options.requireReadOnlyAuditConnection) {
    await assertReadOnlyMigrationAuditConnection(sql, {
      auditDatabaseUrl: options.auditDatabaseUrl,
      writeDatabaseUrl: options.writeDatabaseUrl,
    });
  }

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

export function resolveMigrationGuardDatabaseUrl(
  env: NodeJS.ProcessEnv = process.env,
): GuardDatabaseUrlResolution {
  const auditDatabaseUrl = env.DATABASE_AUDIT_URL ?? env.PROD_DATABASE_AUDIT_URL;
  const requireAuditUrl = shouldRequireAuditDatabaseUrl(env);

  // A read-only preflight (the PROD GitHub workflow) has only the audit URL,
  // so the writer URL is needed only as the fallback.
  if (auditDatabaseUrl) {
    return { databaseUrl: auditDatabaseUrl, source: 'audit', requireAuditUrl };
  }

  if (requireAuditUrl) {
    throw new Error(
      `${AUDIT_SECRET_NAMES} is required for production migration preflight. Set DATABASE_AUDIT_URL on the Railway collabute-gateway service in PROD, or PROD_DATABASE_AUDIT_URL in the protected GitHub production environment.`,
    );
  }

  return { databaseUrl: resolveMigrationDatabaseUrl(env), source: 'write', requireAuditUrl };
}

export function shouldRequireAuditDatabaseUrl(env: NodeJS.ProcessEnv = process.env): boolean {
  if (parseBoolean(env.REQUIRE_DATABASE_AUDIT_URL)) {
    return true;
  }

  const migrationEnvironment = env.MIGRATION_ENVIRONMENT ?? env.RAILWAY_ENVIRONMENT_NAME ?? '';
  return /^(prod|production)$/i.test(migrationEnvironment);
}

export function databaseUsername(databaseUrl: string): string | null {
  try {
    const username = new URL(databaseUrl).username;
    return username ? decodeURIComponent(username) : null;
  } catch {
    return null;
  }
}

async function assertReadOnlyMigrationAuditConnection(
  sql: GuardSql,
  options: {
    auditDatabaseUrl?: string;
    writeDatabaseUrl?: string;
  },
): Promise<void> {
  const errors: string[] = [];
  const auditUsername = options.auditDatabaseUrl
    ? databaseUsername(options.auditDatabaseUrl)
    : null;
  const writeUsername = options.writeDatabaseUrl
    ? databaseUsername(options.writeDatabaseUrl)
    : null;

  if (options.auditDatabaseUrl && options.writeDatabaseUrl) {
    if (options.auditDatabaseUrl === options.writeDatabaseUrl) {
      errors.push('DATABASE_AUDIT_URL must not be the same connection string as DATABASE_URL.');
    }

    if (auditUsername && writeUsername && auditUsername === writeUsername) {
      errors.push(
        `DATABASE_AUDIT_URL must use a different database user than DATABASE_URL. Both resolve to user "${auditUsername}".`,
      );
    }
  }

  const [role] = await sql<
    {
      current_user: string;
      is_superuser: boolean;
      can_create_db: boolean;
      can_create_role: boolean;
      can_replicate: boolean;
      can_bypass_rls: boolean;
      has_write_all_data: boolean;
      has_database_create: boolean;
      has_public_schema_create: boolean;
      drizzle_table_name: string | null;
    }[]
  >`
    SELECT
      current_user,
      r.rolsuper AS is_superuser,
      r.rolcreatedb AS can_create_db,
      r.rolcreaterole AS can_create_role,
      r.rolreplication AS can_replicate,
      r.rolbypassrls AS can_bypass_rls,
      CASE
        WHEN to_regrole('pg_write_all_data') IS NULL THEN false
        ELSE pg_has_role(current_user, 'pg_write_all_data', 'member')
      END AS has_write_all_data,
      has_database_privilege(current_user, current_database(), 'CREATE') AS has_database_create,
      has_schema_privilege(current_user, 'public', 'CREATE') AS has_public_schema_create,
      to_regclass('public.__drizzle_migrations')::text AS drizzle_table_name
    FROM pg_roles r
    WHERE r.rolname = current_user
  `;

  if (!role) {
    throw new Error('Could not inspect migration audit database role.');
  }

  if (role.is_superuser) errors.push(`${role.current_user} must not be a superuser.`);
  if (role.can_create_db) errors.push(`${role.current_user} must not have CREATEDB.`);
  if (role.can_create_role) errors.push(`${role.current_user} must not have CREATEROLE.`);
  if (role.can_replicate) errors.push(`${role.current_user} must not have REPLICATION.`);
  if (role.can_bypass_rls) errors.push(`${role.current_user} must not have BYPASSRLS.`);
  if (role.has_write_all_data) errors.push(`${role.current_user} must not have pg_write_all_data.`);
  if (role.has_database_create) {
    errors.push(`${role.current_user} must not have CREATE on the database.`);
  }
  if (role.has_public_schema_create) {
    errors.push(`${role.current_user} must not have CREATE on schema public.`);
  }

  if (role.drizzle_table_name) {
    const [privileges] = await sql<
      {
        can_select: boolean;
        can_insert: boolean;
        can_update: boolean;
        can_delete: boolean;
        can_truncate: boolean;
        can_references: boolean;
        can_trigger: boolean;
      }[]
    >`
      SELECT
        has_table_privilege(current_user, 'public.__drizzle_migrations', 'SELECT') AS can_select,
        has_table_privilege(current_user, 'public.__drizzle_migrations', 'INSERT') AS can_insert,
        has_table_privilege(current_user, 'public.__drizzle_migrations', 'UPDATE') AS can_update,
        has_table_privilege(current_user, 'public.__drizzle_migrations', 'DELETE') AS can_delete,
        has_table_privilege(current_user, 'public.__drizzle_migrations', 'TRUNCATE') AS can_truncate,
        has_table_privilege(current_user, 'public.__drizzle_migrations', 'REFERENCES') AS can_references,
        has_table_privilege(current_user, 'public.__drizzle_migrations', 'TRIGGER') AS can_trigger
    `;

    if (!privileges?.can_select) {
      errors.push(`${role.current_user} must have SELECT on public.__drizzle_migrations.`);
    }

    const writePrivileges = [
      ['INSERT', privileges?.can_insert],
      ['UPDATE', privileges?.can_update],
      ['DELETE', privileges?.can_delete],
      ['TRUNCATE', privileges?.can_truncate],
      ['REFERENCES', privileges?.can_references],
      ['TRIGGER', privileges?.can_trigger],
    ].filter(([, allowed]) => allowed);

    for (const [privilege] of writePrivileges) {
      errors.push(
        `${role.current_user} must not have ${privilege} on public.__drizzle_migrations.`,
      );
    }

    const extraReadableTables = await sql<
      {
        schema_name: string;
        table_name: string;
      }[]
    >`
      SELECT n.nspname AS schema_name, c.relname AS table_name
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind IN ('r', 'p', 'v', 'm', 'f')
        AND n.nspname NOT IN ('pg_catalog', 'information_schema')
        AND NOT (n.nspname = 'public' AND c.relname = '__drizzle_migrations')
        AND has_table_privilege(current_user, c.oid, 'SELECT')
      ORDER BY n.nspname, c.relname
      LIMIT 20
    `;

    if (extraReadableTables.length > 0) {
      errors.push(
        `${role.current_user} should only read public.__drizzle_migrations, but it can SELECT ${extraReadableTables
          .map((table) => `${table.schema_name}.${table.table_name}`)
          .join(', ')}.`,
      );
    }
  } else {
    console.warn(
      '[migration-guard] warning: public.__drizzle_migrations does not exist yet; skipping audit table privilege checks.',
    );
  }

  if (errors.length > 0) {
    throw new Error(
      `Migration audit connection is not read-only enough:\n${errors
        .map((error) => `- ${error}`)
        .join('\n')}`,
    );
  }
}

function parseBoolean(value: string | undefined): boolean {
  return /^(1|true|yes)$/i.test(value ?? '');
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

if (isEntrypoint(import.meta)) {
  let resolved: GuardDatabaseUrlResolution;
  try {
    resolved = resolveMigrationGuardDatabaseUrl();
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  }

  if (resolved.source === 'write') {
    console.warn(
      `[migration-guard] warning: ${AUDIT_SECRET_NAMES} is not set; using the migration writer connection for the guard. Do not use this fallback in production.`,
    );
  }

  const sql = postgres(resolved.databaseUrl, { max: 1, connect_timeout: 10 });
  const mode = parseMode(process.argv.slice(2));

  runMigrationGuard(sql as unknown as GuardSql, {
    mode,
    requireReadOnlyAuditConnection: resolved.source === 'audit',
    auditDatabaseUrl: resolved.source === 'audit' ? resolved.databaseUrl : undefined,
    // Optional: when set, the guard checks the audit login isn't the writer.
    writeDatabaseUrl: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
  })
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
