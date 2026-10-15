import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { isEntrypoint } from './is-entrypoint';

type DoctorMode = 'check' | 'fix';

interface JournalEntry {
  idx: number;
  version: string;
  when: number;
  tag: string;
  breakpoints: boolean;
}

interface Journal {
  version: string;
  dialect: string;
  entries: JournalEntry[];
}

export interface DoctorIssue {
  severity: 'error' | 'warning';
  code: string;
  message: string;
}

interface DoctorOptions {
  mode: DoctorMode;
  baseRef: string;
  migrationsFolder: string;
}

interface DoctorContext {
  options: DoctorOptions;
  currentJournal: Journal;
  baseJournal: Journal | null;
  changedPaths: Set<string>;
  sqlFiles: Set<string>;
}

const DEFAULT_BASE_REF = process.env.MIGRATION_DOCTOR_BASE_REF ?? 'origin/main';
const DEFAULT_MIGRATIONS_FOLDER = './drizzle';
const DESTRUCTIVE_ALLOW_MARKER = 'migration-doctor: allow-destructive';

const destructivePatterns: Array<{ code: string; pattern: RegExp; description: string }> = [
  {
    code: 'drop-table',
    pattern: /\bDROP\s+TABLE\b/i,
    description: 'drops a table',
  },
  {
    code: 'drop-column',
    pattern: /\bDROP\s+COLUMN\b/i,
    description: 'drops a column',
  },
  {
    code: 'drop-type',
    pattern: /\bDROP\s+TYPE\b/i,
    description: 'drops a type',
  },
  {
    code: 'truncate-table',
    pattern: /\bTRUNCATE\b/i,
    description: 'truncates data',
  },
  {
    code: 'delete-data',
    pattern: /\bDELETE\s+FROM\b/i,
    description: 'deletes data',
  },
  {
    code: 'rename-object',
    pattern: /\bALTER\s+TABLE\b[\s\S]*\bRENAME\b/i,
    description: 'renames a table or column',
  },
  {
    code: 'set-not-null',
    pattern: /\bSET\s+NOT\s+NULL\b/i,
    description: 'adds a NOT NULL constraint',
  },
  {
    code: 'add-not-null-column',
    pattern: /\bADD\s+COLUMN(?:\s+IF\s+NOT\s+EXISTS)?\s+[^;]+\bNOT\s+NULL\b/i,
    description: 'adds a NOT NULL column',
  },
  {
    code: 'alter-column-type',
    pattern: /\bALTER\s+COLUMN\b[\s\S]*\bSET\s+DATA\s+TYPE\b/i,
    description: 'changes a column type',
  },
  {
    code: 'create-type',
    pattern: /\bCREATE\s+TYPE\b/i,
    description: 'creates a PostgreSQL type without an idempotent wrapper',
  },
];

const idempotencyPatterns: Array<{ code: string; pattern: RegExp; description: string }> = [
  {
    code: 'non-idempotent-add-column',
    pattern: /^ALTER TABLE\s+"[^"]+"\s+ADD COLUMN(?!\s+IF NOT EXISTS)\s+/gim,
    description: 'uses ADD COLUMN without IF NOT EXISTS',
  },
  {
    code: 'non-idempotent-create-table',
    pattern: /^CREATE TABLE(?!\s+IF NOT EXISTS)\s+/gim,
    description: 'uses CREATE TABLE without IF NOT EXISTS',
  },
  {
    code: 'non-idempotent-create-index',
    pattern: /^CREATE\s+(UNIQUE\s+)?INDEX(?!\s+IF NOT EXISTS)\s+/gim,
    description: 'uses CREATE INDEX without IF NOT EXISTS',
  },
];

function parseArgs(args: string[]): DoctorOptions {
  let mode: DoctorMode = 'check';
  let baseRef = DEFAULT_BASE_REF;
  let migrationsFolder = DEFAULT_MIGRATIONS_FOLDER;

  for (const arg of args) {
    if (arg === '--fix' || arg === '--mode=fix') {
      mode = 'fix';
      continue;
    }
    if (arg === '--check' || arg === '--mode=check') {
      mode = 'check';
      continue;
    }
    if (arg.startsWith('--base-ref=')) {
      baseRef = arg.slice('--base-ref='.length);
      continue;
    }
    if (arg.startsWith('--migrations-folder=')) {
      migrationsFolder = arg.slice('--migrations-folder='.length);
    }
  }

  return { mode, baseRef, migrationsFolder };
}

function readJournal(migrationsFolder: string): Journal {
  const journalPath = path.join(migrationsFolder, 'meta', '_journal.json');
  return JSON.parse(readFileSync(journalPath, 'utf8')) as Journal;
}

function writeJournal(migrationsFolder: string, journal: Journal): void {
  const journalPath = path.join(migrationsFolder, 'meta', '_journal.json');
  writeFileSync(journalPath, `${JSON.stringify(journal, null, 2)}\n`);
}

function readBaseJournal(baseRef: string, migrationsFolder: string): Journal | null {
  try {
    const output = execFileSync(
      'git',
      ['show', `${baseRef}:${migrationsFolder.replace(/^\.\//, '')}/meta/_journal.json`],
      { stdio: ['ignore', 'pipe', 'ignore'] },
    );
    return JSON.parse(output.toString('utf8')) as Journal;
  } catch {
    return null;
  }
}

function getChangedPaths(baseRef: string): Set<string> {
  // Untracked migration files count as changes: a leftover from a stale
  // generate would otherwise pass as "legacy drift" until someone commits it.
  return new Set([
    ...gitLines(['diff', '--name-only', `${baseRef}...HEAD`]),
    ...gitLines(['ls-files', '--others', '--exclude-standard', '--', 'drizzle']),
  ]);
}

function gitLines(args: string[]): string[] {
  try {
    return execFileSync('git', args, { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString('utf8')
      .split('\n')
      .filter(Boolean);
  } catch {
    return [];
  }
}

function getSqlFiles(migrationsFolder: string): Set<string> {
  return new Set(
    readdirSync(migrationsFolder)
      .filter((name) => name.endsWith('.sql'))
      .map((name) => name.replace(/\.sql$/, '')),
  );
}

function migrationPrefix(tag: string): number | null {
  const match = tag.match(/^(\d{4})_/);
  return match ? Number(match[1]) : null;
}

function maxMigrationWhen(entries: JournalEntry[]): number {
  return entries.reduce((max, entry) => Math.max(max, entry.when), 0);
}

function maxMigrationPrefix(entries: JournalEntry[]): number {
  return entries.reduce((max, entry) => Math.max(max, migrationPrefix(entry.tag) ?? 0), 0);
}

function changedMigrationTags(context: DoctorContext): Set<string> {
  const tags = new Set<string>();
  const entryByTag = new Map(context.currentJournal.entries.map((entry) => [entry.tag, entry]));
  const baseTags = context.baseJournal
    ? new Set(context.baseJournal.entries.map((entry) => entry.tag))
    : null;

  if (baseTags) {
    for (const entry of context.currentJournal.entries) {
      if (!baseTags.has(entry.tag)) {
        tags.add(entry.tag);
      }
    }
  }

  for (const changedPath of context.changedPaths) {
    if (!changedPath.startsWith(`${context.options.migrationsFolder.replace(/^\.\//, '')}/`)) {
      continue;
    }
    const fileName = path.basename(changedPath);
    if (!fileName.endsWith('.sql')) {
      continue;
    }
    const tag = fileName.replace(/\.sql$/, '');
    if (entryByTag.has(tag)) {
      tags.add(tag);
    }
  }

  return tags;
}

function hasDestructiveOverride(sql: string): boolean {
  return sql.includes(DESTRUCTIVE_ALLOW_MARKER);
}

export function analyzeMigrationSql(tag: string, sql: string): DoctorIssue[] {
  const issues: DoctorIssue[] = [];
  const destructiveOverride = hasDestructiveOverride(sql);

  for (const check of destructivePatterns) {
    if (check.pattern.test(sql) && !destructiveOverride) {
      issues.push({
        severity: 'error',
        code: check.code,
        message: `${tag} ${check.description}. Split destructive cleanup into an explicit reviewed migration plan or add ${DESTRUCTIVE_ALLOW_MARKER}.`,
      });
    }
  }

  for (const check of idempotencyPatterns) {
    check.pattern.lastIndex = 0;
    if (check.pattern.test(sql)) {
      issues.push({
        severity: 'error',
        code: check.code,
        message: `${tag} ${check.description}. Run the idempotent rewrite or make the migration retry-safe.`,
      });
    }
  }

  return issues;
}

export function rewriteIdempotentMigrationSql(sql: string): string {
  return sql
    .replace(
      /^ALTER TABLE\s+("[^"]+")\s+ADD COLUMN(?!\s+IF NOT EXISTS)\s+/gim,
      'ALTER TABLE $1 ADD COLUMN IF NOT EXISTS ',
    )
    .replace(/^CREATE TABLE(?!\s+IF NOT EXISTS)\s+/gim, 'CREATE TABLE IF NOT EXISTS ')
    .replace(/^CREATE UNIQUE INDEX(?!\s+IF NOT EXISTS)\s+/gim, 'CREATE UNIQUE INDEX IF NOT EXISTS ')
    .replace(/^CREATE INDEX(?!\s+IF NOT EXISTS)\s+/gim, 'CREATE INDEX IF NOT EXISTS ');
}

export function analyzeMigrationJournal(context: DoctorContext): DoctorIssue[] {
  const issues: DoctorIssue[] = [];
  const entries = context.currentJournal.entries;
  const tags = new Set<string>();
  const whens = new Set<number>();
  const baseTags = new Set(context.baseJournal?.entries.map((entry) => entry.tag) ?? []);
  const baseMaxWhen = maxMigrationWhen(context.baseJournal?.entries ?? []);
  const baseMaxPrefix = maxMigrationPrefix(context.baseJournal?.entries ?? []);

  if (!context.baseJournal) {
    issues.push({
      severity: 'warning',
      code: 'base-ref-missing',
      message: `Could not read migration journal from ${context.options.baseRef}. Forward-order checks will use changed SQL paths only.`,
    });
  }

  for (const entry of entries) {
    if (tags.has(entry.tag)) {
      issues.push({
        severity: 'error',
        code: 'duplicate-tag',
        message: `Duplicate migration journal tag: ${entry.tag}.`,
      });
    }
    tags.add(entry.tag);

    if (whens.has(entry.when)) {
      issues.push({
        severity: 'error',
        code: 'duplicate-when',
        message: `Duplicate migration timestamp: ${entry.when}.`,
      });
    }
    whens.add(entry.when);

    if (!context.sqlFiles.has(entry.tag)) {
      issues.push({
        severity: 'error',
        code: 'missing-sql',
        message: `Journal references ${entry.tag}, but ${entry.tag}.sql is missing.`,
      });
    }

    if (!baseTags.has(entry.tag) && context.baseJournal) {
      const prefix = migrationPrefix(entry.tag);
      if (entry.when <= baseMaxWhen) {
        issues.push({
          severity: 'error',
          code: 'stale-migration-timestamp',
          message: `${entry.tag} is new but its timestamp ${entry.when} is not newer than the target branch DB head ${baseMaxWhen}. Drizzle can skip this in production.`,
        });
      }
      if (prefix !== null && prefix <= baseMaxPrefix) {
        issues.push({
          severity: 'error',
          code: 'stale-migration-prefix',
          message: `${entry.tag} is new but its numeric prefix is not after target branch prefix ${String(baseMaxPrefix).padStart(4, '0')}. Generate a forward migration.`,
        });
      }
    }
  }

  for (const tag of context.sqlFiles) {
    if (!tags.has(tag)) {
      const sqlPath = `${context.options.migrationsFolder.replace(/^\.\//, '')}/${tag}.sql`;
      const isChanged = context.changedPaths.has(sqlPath);
      issues.push({
        severity: isChanged ? 'error' : 'warning',
        code: 'orphan-sql',
        message: `${tag}.sql exists but is not listed in drizzle/meta/_journal.json.${isChanged ? '' : ' This appears to be legacy drift and is not blocking this branch.'}`,
      });
    }
  }

  return issues;
}

function buildContext(options: DoctorOptions): DoctorContext {
  const currentJournal = readJournal(options.migrationsFolder);
  const baseJournal = readBaseJournal(options.baseRef, options.migrationsFolder);
  const changedPaths = getChangedPaths(options.baseRef);
  const sqlFiles = getSqlFiles(options.migrationsFolder);

  return {
    options,
    currentJournal,
    baseJournal,
    changedPaths,
    sqlFiles,
  };
}

function analyzeContext(context: DoctorContext): DoctorIssue[] {
  const issues = analyzeMigrationJournal(context);
  const tags = changedMigrationTags(context);

  for (const tag of tags) {
    const sqlPath = path.join(context.options.migrationsFolder, `${tag}.sql`);
    if (!existsSync(sqlPath)) {
      continue;
    }
    issues.push(...analyzeMigrationSql(tag, readFileSync(sqlPath, 'utf8')));
  }

  return issues;
}

function staleAddedMigrations(context: DoctorContext): JournalEntry[] {
  const baseTags = new Set(context.baseJournal?.entries.map((entry) => entry.tag) ?? []);
  const baseMaxWhen = maxMigrationWhen(context.baseJournal?.entries ?? []);
  const baseMaxPrefix = maxMigrationPrefix(context.baseJournal?.entries ?? []);

  return context.currentJournal.entries.filter((entry) => {
    if (baseTags.has(entry.tag)) {
      return false;
    }
    const prefix = migrationPrefix(entry.tag);
    return entry.when <= baseMaxWhen || (prefix !== null && prefix <= baseMaxPrefix);
  });
}

function removeStaleAddedMigrations(context: DoctorContext): number {
  const stale = staleAddedMigrations(context);
  if (stale.length === 0) {
    return 0;
  }

  const staleTags = new Set(stale.map((entry) => entry.tag));
  context.currentJournal.entries = context.currentJournal.entries.filter(
    (entry) => !staleTags.has(entry.tag),
  );
  writeJournal(context.options.migrationsFolder, context.currentJournal);

  for (const entry of stale) {
    const sqlPath = path.join(context.options.migrationsFolder, `${entry.tag}.sql`);
    if (existsSync(sqlPath)) {
      rmSync(sqlPath);
      console.log(`[migration-doctor] removed stale migration ${entry.tag}.sql`);
    }
  }

  return stale.length;
}

function rewriteChangedMigrations(context: DoctorContext): number {
  let rewritten = 0;

  for (const tag of changedMigrationTags(context)) {
    const sqlPath = path.join(context.options.migrationsFolder, `${tag}.sql`);
    if (!existsSync(sqlPath)) {
      continue;
    }

    const original = readFileSync(sqlPath, 'utf8');
    const updated = rewriteIdempotentMigrationSql(original);
    if (updated !== original) {
      writeFileSync(sqlPath, updated);
      rewritten += 1;
      console.log(`[migration-doctor] rewrote additive migration ${tag}.sql as retry-safe SQL`);
    }
  }

  return rewritten;
}

function runCommand(command: string, args: string[]): void {
  const result = spawnSync(command, args, {
    stdio: 'inherit',
    env: process.env,
  });

  if (result.status !== 0) {
    throw new Error(`${command} ${args.join(' ')} failed`);
  }
}

function printIssues(issues: DoctorIssue[]): void {
  for (const issue of issues) {
    const prefix = issue.severity === 'error' ? 'error' : 'warning';
    console.error(`[migration-doctor] ${prefix} ${issue.code}: ${issue.message}`);
  }
}

async function run(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));

  if (options.mode === 'fix') {
    const context = buildContext(options);
    const removed = removeStaleAddedMigrations(context);
    if (removed > 0) {
      console.log(`[migration-doctor] removed ${removed} stale added migration(s)`);
    }
    runCommand('bun', ['run', 'db:generate']);
    const generatedContext = buildContext(options);
    const rewritten = rewriteChangedMigrations(generatedContext);
    if (rewritten > 0) {
      console.log(`[migration-doctor] rewrote ${rewritten} migration file(s)`);
    }
  }

  const context = buildContext(options);
  const issues = analyzeContext(context);
  const errors = issues.filter((issue) => issue.severity === 'error');

  if (issues.length > 0) {
    printIssues(issues);
  }

  if (errors.length > 0) {
    console.error(
      `[migration-doctor] failed with ${errors.length} error(s). Use db:doctor:fix for safe regeneration, or write an explicit migration plan for destructive changes.`,
    );
    process.exit(1);
  }

  console.log('[migration-doctor] migration checks passed');
}

if (isEntrypoint(import.meta)) {
  run().catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(1);
  });
}
