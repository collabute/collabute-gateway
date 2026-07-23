import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { resolveMigrationGuardDatabaseUrl, runMigrationGuard } from './check-migrations-against-db';
import { retryTransientConnection } from './connection-retry';
import { waitForMigrationLock } from './migration-lock';

const MIGRATION_LOCK_ID = 123456789;
const MIGRATION_LOCK_TIMEOUT_MS = 120_000;
const MIGRATION_LOCK_POLL_INTERVAL_MS = 1_000;

/**
 * Database migration script with locking to prevent race conditions
 *
 * This runs on app startup. PostgreSQL advisory locks ensure only one
 * instance runs migrations at a time.
 */
async function runMigrations() {
  const databaseUrl = process.env.DATABASE_URL;

  if (!databaseUrl) {
    console.error('❌ DATABASE_URL environment variable is required');
    process.exit(1);
  }

  console.log('🔄 Attempting to run database migrations...');

  const guardDatabase = resolveMigrationGuardDatabaseUrl();
  const migrationClient = postgres(databaseUrl, {
    max: 1,
    connect_timeout: 10, // 10 second connection timeout
  });
  const auditGuardClient =
    guardDatabase.source === 'audit'
      ? postgres(guardDatabase.databaseUrl, {
          max: 1,
          connect_timeout: 10,
        })
      : null;
  const guardClient = auditGuardClient ?? migrationClient;

  try {
    // PostgreSQL advisory lock to prevent concurrent migrations. Polling keeps
    // the wait cancellable so a timeout cannot strand a blocking query/client.
    const lockResult = await waitForMigrationLock({
      tryAcquire: async () => {
        const result = await retryTransientConnection(
          () => migrationClient`SELECT pg_try_advisory_lock(${MIGRATION_LOCK_ID}) as acquired`,
          {
            maxAttempts: 4,
            initialDelayMs: 1_000,
            onRetry: (_error, attempt, delayMs) =>
              console.warn(
                `⚠️ Database connection failed on attempt ${attempt}; retrying in ${delayMs}ms`,
              ),
          },
        );
        return result[0]?.acquired === true;
      },
      timeoutMs: MIGRATION_LOCK_TIMEOUT_MS,
      pollIntervalMs: MIGRATION_LOCK_POLL_INTERVAL_MS,
      onWait: () => console.log('⏳ Another instance is running migrations, waiting...'),
    });

    console.log(
      lockResult.waited ? '🔒 Acquired migration lock after waiting' : '🔒 Acquired migration lock',
    );
    console.log('🧪 Running migration preflight guard');
    await runMigrationGuard(guardClient, {
      mode: 'pre',
      requireReadOnlyAuditConnection: guardDatabase.source === 'audit',
      auditDatabaseUrl: guardDatabase.source === 'audit' ? guardDatabase.databaseUrl : undefined,
      writeDatabaseUrl: databaseUrl,
    });

    console.log('📂 Running migrations from ./drizzle');

    const db = drizzle(migrationClient);
    await migrate(db, {
      migrationsFolder: './drizzle',
      migrationsSchema: 'public',
    });

    // PostgreSQL cannot safely use a newly-added enum value inside the same
    // transaction that adds it. Drizzle wraps pending migrations in one
    // transaction, so publish this consent surface only after that commit.
    await migrationClient`
      INSERT INTO "meeting_capture_disclosures" (
        "id", "surface", "version", "sha256", "document_url", "published_at", "expires_at", "revoked_at", "created_at", "updated_at"
      ) VALUES (
        'capture_disclosure_browser_extension_privacy_2026_05',
        'BROWSER_EXTENSION',
        'privacy-2026-05',
        'aedd4426087bc626312fc0c04ff9a7cfc861588e0c63cb23b8572b8f78ca1664',
        'https://collabute.ai/privacy-policy',
        '2026-05-01T00:00:00.000Z',
        NULL,
        NULL,
        NOW(),
        NOW()
      ) ON CONFLICT ("surface", "version") DO NOTHING
    `;

    console.log('✅ Migrations completed successfully');

    console.log('🧪 Running migration postflight guard');
    // Verify through the writer connection that just ran Drizzle; audit URLs can lag or point elsewhere.
    await runMigrationGuard(migrationClient, {
      mode: 'post',
      requireReadOnlyAuditConnection: false,
      writeDatabaseUrl: databaseUrl,
    });

    // Release the lock
    await migrationClient`SELECT pg_advisory_unlock(${MIGRATION_LOCK_ID})`;
    console.log('🔓 Released migration lock');
  } catch (error) {
    console.error('❌ Migration failed:', error);
    // Release lock on error
    try {
      await migrationClient`SELECT pg_advisory_unlock(${MIGRATION_LOCK_ID})`;
    } catch {
      // Best effort: the client may not own the lock or the connection may already be unavailable.
    }
    throw error;
  } finally {
    await auditGuardClient?.end();
    await migrationClient.end();
  }
}

// Run migrations
runMigrations().catch((error) => {
  console.error('Fatal migration error:', error);
  process.exit(1);
});
