import type { DbMigration, LocalMigration } from './check-migrations-against-db';
import {
  analyzeMigrationState,
  assertDirectMigrationConnection,
  databaseUsername,
  resolveMigrationDatabaseUrl,
  resolveMigrationGuardDatabaseUrl,
  shouldRequireAuditDatabaseUrl,
} from './check-migrations-against-db';

const local = (tag: string, when: number, hash = `${tag}-hash`): LocalMigration => ({
  idx: Number(tag.slice(0, 4)),
  when,
  tag,
  filePath: `drizzle/${tag}.sql`,
  hash,
});

const db = (createdAt: number, hash: string, id = createdAt): DbMigration => ({
  id,
  createdAt,
  hash,
});

describe('analyzeMigrationState', () => {
  it('passes when every migration up to the DB head is recorded with matching hashes', () => {
    const migrations = [local('0001_init', 100), local('0002_next', 200)];
    const result = analyzeMigrationState(
      migrations,
      [db(100, '0001_init-hash'), db(200, '0002_next-hash')],
      'pre',
    );

    expect(result).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('fails when an older local migration is missing behind the DB head', () => {
    const migrations = [
      local('0001_init', 100),
      local('0002_missing', 200),
      local('0003_head', 300),
    ];
    const result = analyzeMigrationState(
      migrations,
      [db(100, '0001_init-hash'), db(300, '0003_head-hash')],
      'pre',
    );

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('0002_missing is older than current DB head');
  });

  it('allows a future local migration to be missing before migrate runs', () => {
    const migrations = [local('0001_init', 100), local('0002_future', 200)];
    const result = analyzeMigrationState(migrations, [db(100, '0001_init-hash')], 'pre');

    expect(result).toEqual({ ok: true, errors: [], warnings: [] });
  });

  it('requires future migrations to be recorded after migrate runs', () => {
    const migrations = [local('0001_init', 100), local('0002_future', 200)];
    const result = analyzeMigrationState(migrations, [db(100, '0001_init-hash')], 'post');

    expect(result.ok).toBe(false);
    expect(result.errors).toContain('0002_future was not recorded after migration completed.');
  });

  it('accepts an equivalent migration hash recorded under a different timestamp', () => {
    const migrations = [local('0001_init', 100), local('0002_renamed', 200, 'same-sql-hash')];
    const result = analyzeMigrationState(
      migrations,
      [db(100, '0001_init-hash'), db(250, 'same-sql-hash')],
      'post',
    );

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toContain(
      '0002_renamed has hash same-sql-hash recorded at created_at 250 instead of 200. Treating it as an equivalent migration record.',
    );
  });

  it('accepts the immutable DEV combined browser-speaker migration for PROD split hashes', () => {
    const combinedHash = '560dfe126f15066be45d2b3c01178d27eb17cb892653f8c1cad5556f79b7fdb0';
    const splitSchemaHash = '7ce12e91c51aa45cf6e433da9d6071e27941675ff15e66004621bf9820488b5d';
    const splitProviderHash =
      '2a8f1e925f5817064ed47322c23ee366b6bdfebf15217b5c925a4c0672c86411';
    const migrations = [
      local('0093_browser_speakers', 200, splitSchemaHash),
      local('0094_provider_timestamps', 250, splitProviderHash),
    ];
    const result = analyzeMigrationState(migrations, [db(300, combinedHash)], 'post');

    expect(result.ok).toBe(true);
    expect(result.errors).toEqual([]);
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain('satisfied by recorded combined migration hash');
  });

  it('warns on legacy hash mismatches before the strict baseline', () => {
    const migrations = [local('0001_init', 100, 'local-hash')];
    const result = analyzeMigrationState(migrations, [db(100, 'db-hash')], 'pre', 200);

    expect(result).toEqual({
      ok: true,
      errors: [],
      warnings: [
        'Legacy migration hash drift: 0001_init has hash local-hash, but DB recorded db-hash for created_at 100.',
      ],
    });
  });

  it('fails on hash mismatches after the strict baseline', () => {
    const migrations = [local('0002_new', 300, 'local-hash')];
    const result = analyzeMigrationState(migrations, [db(300, 'db-hash')], 'pre', 200);

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('has hash local-hash, but DB recorded db-hash');
    expect(result.warnings).toEqual([]);
  });

  it('fails on duplicate local timestamps', () => {
    const migrations = [local('0001_init', 100), local('0002_duplicate', 100)];
    const result = analyzeMigrationState(migrations, [], 'pre');

    expect(result.ok).toBe(false);
    expect(result.errors).toContain('Duplicate local migration when: 100.');
  });

  it('lets the preflight proceed past duplicate ledger rows so a repair migration can run', () => {
    const migrations = [local('0001_init', 100)];
    const duplicated = [db(100, '0001_init-hash', 1), db(100, '0001_init-hash', 2)];
    const result = analyzeMigrationState(migrations, duplicated, 'pre');

    expect(result.ok).toBe(true);
    expect(result.warnings).toContain(
      'Duplicate DB migration created_at: 100. Expecting a repair migration.',
    );
  });

  it('fails the post-migration check on duplicate ledger rows', () => {
    const migrations = [local('0001_init', 100)];
    const duplicated = [db(100, '0001_init-hash', 1), db(100, '0001_init-hash', 2)];
    const result = analyzeMigrationState(migrations, duplicated, 'post');

    expect(result.ok).toBe(false);
    expect(result.errors).toContain('Duplicate DB migration created_at: 100.');
  });
});

describe('assertDirectMigrationConnection', () => {
  const neonUrl = (host: string) => `postgresql://${host}/neondb`;

  it('rejects Neon pooler hosts', () => {
    expect(() =>
      assertDirectMigrationConnection(neonUrl('ep-example-pooler.c-5.us-east-1.aws.neon.tech')),
    ).toThrow(/direct database endpoint/);
  });

  it('accepts direct hosts', () => {
    expect(() =>
      assertDirectMigrationConnection(neonUrl('ep-example.c-5.us-east-1.aws.neon.tech')),
    ).not.toThrow();
    expect(() =>
      assertDirectMigrationConnection('postgresql://localhost:5432/collabute'),
    ).not.toThrow();
  });
});

describe('migration guard database URL resolution', () => {
  const testDatabaseUrl = (username: string, password = 'test-password') => {
    const url = new URL('postgres://db/app');
    url.username = username;
    url.password = password;
    return url.toString();
  };

  it('prefers a dedicated migration writer over the runtime database credential', () => {
    const runtimeUrl = testDatabaseUrl('runtime');
    const migrationUrl = testDatabaseUrl('migrator');
    expect(
      resolveMigrationDatabaseUrl({
        DATABASE_URL: runtimeUrl,
        MIGRATION_DATABASE_URL: migrationUrl,
      }),
    ).toBe(migrationUrl);
  });

  it('keeps DATABASE_URL as a backwards-compatible local migration fallback', () => {
    const localUrl = testDatabaseUrl('local');
    expect(resolveMigrationDatabaseUrl({ DATABASE_URL: localUrl })).toBe(localUrl);
  });

  it('fails closed when neither migration connection is configured', () => {
    expect(() => resolveMigrationDatabaseUrl({})).toThrow('MIGRATION_DATABASE_URL');
  });

  it('uses DATABASE_AUDIT_URL when present', () => {
    expect(
      resolveMigrationGuardDatabaseUrl({
        DATABASE_URL: testDatabaseUrl('writer'),
        DATABASE_AUDIT_URL: testDatabaseUrl('audit'),
      }).source,
    ).toBe('audit');
  });

  it('runs a read-only preflight with only the audit URL', () => {
    const auditUrl = testDatabaseUrl('audit');
    expect(
      resolveMigrationGuardDatabaseUrl({
        DATABASE_AUDIT_URL: auditUrl,
        REQUIRE_DATABASE_AUDIT_URL: 'true',
      }),
    ).toEqual({ databaseUrl: auditUrl, source: 'audit', requireAuditUrl: true });
  });

  it('requires an audit URL for production migration environments', () => {
    expect(() =>
      resolveMigrationGuardDatabaseUrl({
        DATABASE_URL: testDatabaseUrl('writer'),
        MIGRATION_ENVIRONMENT: 'production',
      }),
    ).toThrow('DATABASE_AUDIT_URL');
  });

  it('allows write URL fallback outside production', () => {
    const writerUrl = testDatabaseUrl('writer');
    expect(
      resolveMigrationGuardDatabaseUrl({
        DATABASE_URL: writerUrl,
      }),
    ).toEqual({
      databaseUrl: writerUrl,
      source: 'write',
      requireAuditUrl: false,
    });
  });

  it('uses the dedicated migration writer for non-production guard fallback', () => {
    const migrationUrl = testDatabaseUrl('migrator');
    expect(
      resolveMigrationGuardDatabaseUrl({
        DATABASE_URL: testDatabaseUrl('runtime'),
        MIGRATION_DATABASE_URL: migrationUrl,
      }),
    ).toEqual({
      databaseUrl: migrationUrl,
      source: 'write',
      requireAuditUrl: false,
    });
  });

  it('detects explicit audit requirement and Railway PROD environments', () => {
    expect(shouldRequireAuditDatabaseUrl({ REQUIRE_DATABASE_AUDIT_URL: 'true' })).toBe(true);
    expect(shouldRequireAuditDatabaseUrl({ RAILWAY_ENVIRONMENT_NAME: 'PROD' })).toBe(true);
    expect(shouldRequireAuditDatabaseUrl({ RAILWAY_ENVIRONMENT_NAME: 'staging' })).toBe(false);
  });

  it('extracts database usernames for write/audit separation checks', () => {
    expect(databaseUsername(testDatabaseUrl('audit_user', 'p@ss'))).toBe('audit_user');
    expect(databaseUsername('not-a-url')).toBeNull();
  });
});
