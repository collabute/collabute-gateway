import { describe, expect, it } from 'bun:test';
import {
  analyzeMigrationJournal,
  analyzeMigrationSql,
  rewriteIdempotentMigrationSql,
} from './migration-doctor';

const entry = (tag: string, when: number, idx = Number(tag.slice(0, 4))) => ({
  idx,
  version: '7',
  when,
  tag,
  breakpoints: true,
});

describe('migration doctor SQL checks', () => {
  it('allows additive idempotent migrations', () => {
    const issues = analyzeMigrationSql(
      '0040_add_calendar_watch_state',
      'ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_channel_id" text;',
    );

    expect(issues).toEqual([]);
  });

  it('blocks destructive migrations unless explicitly reviewed', () => {
    const issues = analyzeMigrationSql(
      '0041_drop_suggestions',
      'DROP TABLE "task_suggestions" CASCADE;',
    );

    expect(issues.map((issue) => issue.code)).toContain('drop-table');
  });

  it('blocks non-idempotent additive SQL', () => {
    const issues = analyzeMigrationSql(
      '0040_add_column',
      'ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_channel_id" text;',
    );

    expect(issues.map((issue) => issue.code)).toContain('non-idempotent-add-column');
  });

  it('blocks NOT NULL columns from the default additive path', () => {
    const issues = analyzeMigrationSql(
      '0040_add_required_column',
      'ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_status" text NOT NULL;',
    );

    expect(issues.map((issue) => issue.code)).toContain('add-not-null-column');
  });

  it('blocks CREATE TYPE unless it is wrapped in an explicit plan', () => {
    const issues = analyzeMigrationSql(
      '0040_add_enum',
      'CREATE TYPE "public"."meeting_kind" AS ENUM(\'internal\', \'external\');',
    );

    expect(issues.map((issue) => issue.code)).toContain('create-type');
  });

  it('rewrites additive statements to idempotent SQL in fix mode', () => {
    const sql = [
      'CREATE TABLE "calendar_watch" ("id" text PRIMARY KEY);',
      'CREATE UNIQUE INDEX "calendar_watch_id_idx" ON "calendar_watch" ("id");',
      'CREATE INDEX "calendar_watch_status_idx" ON "calendar_watch" ("status");',
      'ALTER TABLE "calendar_sync_state" ADD COLUMN "watch_channel_id" text;',
    ].join('\n');

    expect(rewriteIdempotentMigrationSql(sql)).toBe(
      [
        'CREATE TABLE IF NOT EXISTS "calendar_watch" ("id" text PRIMARY KEY);',
        'CREATE UNIQUE INDEX IF NOT EXISTS "calendar_watch_id_idx" ON "calendar_watch" ("id");',
        'CREATE INDEX IF NOT EXISTS "calendar_watch_status_idx" ON "calendar_watch" ("status");',
        'ALTER TABLE "calendar_sync_state" ADD COLUMN IF NOT EXISTS "watch_channel_id" text;',
      ].join('\n'),
    );
  });
});

describe('migration doctor journal checks', () => {
  it('rejects new migrations older than the target branch head', () => {
    const issues = analyzeMigrationJournal({
      options: { baseRef: 'origin/main', migrationsFolder: './drizzle', mode: 'check' },
      currentJournal: {
        version: '7',
        dialect: 'postgresql',
        entries: [entry('0039_head', 300), entry('0030_late_old_migration', 200, 40)],
      },
      baseJournal: {
        version: '7',
        dialect: 'postgresql',
        entries: [entry('0039_head', 300)],
      },
      changedPaths: new Set(),
      sqlFiles: new Set(['0039_head', '0030_late_old_migration']),
    } as never);

    expect(issues.map((issue) => issue.code)).toEqual(
      expect.arrayContaining(['stale-migration-timestamp', 'stale-migration-prefix']),
    );
  });

  it('warns instead of treating all historical migrations as new when base ref is unavailable', () => {
    const issues = analyzeMigrationJournal({
      options: { baseRef: 'origin/missing', migrationsFolder: './drizzle', mode: 'check' },
      currentJournal: {
        version: '7',
        dialect: 'postgresql',
        entries: [entry('0001_legacy', 100), entry('0002_legacy', 200)],
      },
      baseJournal: null,
      changedPaths: new Set(),
      sqlFiles: new Set(['0001_legacy', '0002_legacy']),
    } as never);

    expect(issues).toEqual([
      expect.objectContaining({
        code: 'base-ref-missing',
        severity: 'warning',
      }),
    ]);
  });
});
