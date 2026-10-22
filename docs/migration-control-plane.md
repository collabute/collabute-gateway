# Migration Control Plane

The gateway is the schema authority for the Collabute backend. It owns Drizzle
schema files, migration generation, migration history, and production migration
execution for the shared PostgreSQL database.

## Guarantees

- New migrations must move forward from the target branch migration head.
- New migrations must be retry-safe by default.
- Destructive SQL is blocked unless a migration explicitly opts into manual
  review with `migration-doctor: allow-destructive`.
- Production migration runs are guarded before and after Drizzle executes.
- Gateway migrations run before dependent microservices deploy code that uses
  new columns or tables.

## Local Workflow

Use the doctor when schema files change:

```bash
pnpm run db:doctor
```

If a branch is stale or a migration was generated out of order:

```bash
pnpm run db:doctor:fix
```

The fix mode removes newly-added migrations that are older than the target
branch head, regenerates from the current schema, rewrites additive SQL to
idempotent SQL, and then re-runs the doctor checks. If Drizzle generates
destructive SQL, the doctor blocks it so the developer writes an explicit
expand/contract plan instead of shipping an accidental drop.

## CI Workflow

Gateway CI runs:

```bash
pnpm run typecheck
pnpm run db:doctor
pnpm run db:check
```

`db:doctor` is the static migration gate. `db:check` verifies Drizzle generation
drift and then runs the doctor again.

## Read-Only Production Preflight

Production-aware checks must not use the write-capable `DATABASE_URL`. Create a
dedicated PostgreSQL role that can only read Drizzle migration history:

```sql
CREATE ROLE collabute_migration_audit LOGIN PASSWORD '<strong-random-password>';
ALTER ROLE collabute_migration_audit
  NOSUPERUSER
  NOCREATEDB
  NOCREATEROLE
  NOREPLICATION
  NOBYPASSRLS;

REVOKE ALL ON SCHEMA public FROM collabute_migration_audit;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM collabute_migration_audit;

GRANT CONNECT ON DATABASE "<database-name-from-DATABASE_URL>" TO collabute_migration_audit;
GRANT USAGE ON SCHEMA public TO collabute_migration_audit;
GRANT SELECT ON TABLE public.__drizzle_migrations TO collabute_migration_audit;
```

Use the same host, port, database, and SSL settings as `DATABASE_URL`, but use
the `collabute_migration_audit` user and password.

Add the read-only URL in two places:

- AWS: SSM Parameter Store `/collabute/prod/gateway/DATABASE_AUDIT_URL`
  (`scripts/ssm-secret.sh prod DATABASE_AUDIT_URL gateway` in `collabute-infra`),
  then force a new ECS deployment of `gateway`.
- GitHub: `collabute-gateway` repository -> Settings -> Environments ->
  `production` -> Environment secrets -> `PROD_DATABASE_AUDIT_URL`.

Also set `REQUIRE_DATABASE_AUDIT_URL=true` in the PROD gateway SSM config.
PROD is detected automatically from `MIGRATION_ENVIRONMENT=PROD` (set by infra
on the PROD gateway), but the explicit flag keeps the deployment fail-closed if
that variable is ever dropped.

The manual workflow `Gateway PROD Migration Preflight` validates the selected
branch against PROD using only `PROD_DATABASE_AUDIT_URL`. It does not receive
the write-capable `DATABASE_URL`.

## Production Workflow

Every gateway container runs `scripts/migrate.ts` on start (`scripts/start.sh`)
before serving traffic. The migration script:

1. Acquires a PostgreSQL advisory lock.
2. Runs the migration preflight guard against `public.__drizzle_migrations`
   through `DATABASE_AUDIT_URL`.
3. Applies Drizzle migrations from `./drizzle`.
4. Runs the postflight guard through `DATABASE_AUDIT_URL` to confirm every
   local migration is recorded.
5. Releases the advisory lock.

The guard treats hash drift at or before `0039_tricky_silvermane`
(`created_at = 1777988603812`) as legacy drift and logs it as a warning. Hash
mismatches after that baseline fail the deployment. This keeps production
compatible with old migration files that were edited before the guard existed,
while making every new migration immutable.

Meeting, task, and communication services must deploy after this gateway
pre-deploy migration succeeds.

## Safe Schema Patterns

Allowed by default:

- `ADD COLUMN IF NOT EXISTS` with nullable columns.
- `CREATE TABLE IF NOT EXISTS`.
- `CREATE INDEX IF NOT EXISTS`.
- Forward migrations whose journal timestamp is newer than the target branch
  migration head.

Blocked by default:

- `DROP TABLE`, `DROP COLUMN`, `DROP TYPE`.
- `TRUNCATE` or `DELETE FROM`.
- table or column renames.
- `SET NOT NULL`.
- column type rewrites.
- new migrations whose timestamp or numeric prefix is behind the target branch.

Destructive changes require an explicit expand/contract plan and a reviewed
migration that includes `migration-doctor: allow-destructive`.
