import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

async function repairKnownSchemaDrift(migrationClient: postgres.Sql) {
  console.log('🔧 Checking for known schema drift...');

  await migrationClient`
    ALTER TABLE "calendar_sync_state"
    ADD COLUMN IF NOT EXISTS "last_webhook_at" timestamp with time zone
  `;
  await migrationClient`
    ALTER TABLE "calendar_sync_state"
    ADD COLUMN IF NOT EXISTS "watch_channel_id" text
  `;
  await migrationClient`
    ALTER TABLE "calendar_sync_state"
    ADD COLUMN IF NOT EXISTS "watch_resource_id" text
  `;
  await migrationClient`
    ALTER TABLE "calendar_sync_state"
    ADD COLUMN IF NOT EXISTS "watch_resource_uri" text
  `;
  await migrationClient`
    ALTER TABLE "calendar_sync_state"
    ADD COLUMN IF NOT EXISTS "watch_verification_token" text
  `;
  await migrationClient`
    ALTER TABLE "calendar_sync_state"
    ADD COLUMN IF NOT EXISTS "watch_status" text
  `;
  await migrationClient`
    ALTER TABLE "calendar_sync_state"
    ADD COLUMN IF NOT EXISTS "watch_expires_at" timestamp with time zone
  `;
  await migrationClient`
    ALTER TABLE "calendar_sync_state"
    ADD COLUMN IF NOT EXISTS "watch_last_renewed_at" timestamp with time zone
  `;
  await migrationClient`
    ALTER TABLE "calendar_sync_state"
    ADD COLUMN IF NOT EXISTS "watch_last_error" text
  `;

  console.log('✅ Known schema drift repaired');
}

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

  const migrationClient = postgres(databaseUrl, {
    max: 1,
    connect_timeout: 10, // 10 second connection timeout
  });

  try {
    // PostgreSQL advisory lock to prevent concurrent migrations
    // Lock ID: 123456789 (arbitrary unique number)
    const lockResult = await migrationClient`SELECT pg_try_advisory_lock(123456789) as acquired`;

    if (!lockResult[0]?.acquired) {
      console.log('⏳ Another instance is running migrations, waiting...');
      // Wait for lock with timeout (blocks until other instance releases or timeout)
      // Use a promise race to add a timeout
      const lockPromise = migrationClient`SELECT pg_advisory_lock(123456789)`;
      const timeoutPromise = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Migration lock timeout after 30s')), 30000),
      );

      await Promise.race([lockPromise, timeoutPromise]);
      await migrationClient`SELECT pg_advisory_unlock(123456789)`;
      console.log('✅ Migrations completed by another instance');
      await migrationClient.end();
      return;
    }

    console.log('🔒 Acquired migration lock');
    console.log('📂 Running migrations from ./drizzle');

    const db = drizzle(migrationClient);
    await migrate(db, {
      migrationsFolder: './drizzle',
      migrationsSchema: 'public',
    });

    console.log('✅ Migrations completed successfully');

    await repairKnownSchemaDrift(migrationClient);

    // Release the lock
    await migrationClient`SELECT pg_advisory_unlock(123456789)`;
    console.log('🔓 Released migration lock');
  } catch (error) {
    console.error('❌ Migration failed:', error);
    // Release lock on error
    try {
      await migrationClient`SELECT pg_advisory_unlock(123456789)`;
    } catch {}
    throw error;
  } finally {
    await migrationClient.end();
  }
}

// Run migrations
runMigrations().catch((error) => {
  console.error('Fatal migration error:', error);
  process.exit(1);
});
