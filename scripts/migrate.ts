import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';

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

  const migrationClient = postgres(databaseUrl, { max: 1 });

  try {
    // PostgreSQL advisory lock to prevent concurrent migrations
    // Lock ID: 123456789 (arbitrary unique number)
    const lockResult = await migrationClient`SELECT pg_try_advisory_lock(123456789) as acquired`;

    if (!lockResult[0]?.acquired) {
      console.log('⏳ Another instance is running migrations, waiting...');
      // Wait for lock (blocks until other instance releases)
      await migrationClient`SELECT pg_advisory_lock(123456789)`;
      await migrationClient`SELECT pg_advisory_unlock(123456789)`;
      console.log('✅ Migrations completed by another instance');
      await migrationClient.end();
      return;
    }

    console.log('🔒 Acquired migration lock');
    console.log('📂 Running migrations from ./drizzle');

    const db = drizzle(migrationClient);
    await migrate(db, { migrationsFolder: './drizzle' });

    console.log('✅ Migrations completed successfully');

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
