# Gateway CI/CD Branch Pipeline Guide

This guide defines the production-safe workflow for schema generation, migration checks, and database migrations across your branch model:

- `develop` -> development
- `release/*` -> staging
- `main` / `master` -> production

## Goal

Ensure every schema change is:

1. generated correctly,
2. committed with its migration artifacts,
3. validated in CI,
4. migrated in the correct environment during promotion.

---

## 1. Files in this setup

### Workflow files

- `.github/workflows/gateway-ci.yml`
- `.github/workflows/gateway-db-migrate.yml`

### Validation script

- `scripts/check-migration-drift.sh`

### Package scripts

- `typecheck`: `tsc --noEmit --incremental false -p tsconfig.json`
- `db:check`: `bash scripts/check-migration-drift.sh`
- `db:generate`: `drizzle-kit generate`
- `db:migrate`: `drizzle-kit migrate`
- `migrate`: `pnpm run migrate` (advisory lock via `tsx scripts/migrate.ts`)

---

## 2. One-time GitHub configuration

## Environments

Create these GitHub Environments:

1. `development`
2. `staging`
3. `production`

## Secrets

Add these secrets (environment-level preferred):

1. `DATABASE_URL_DEVELOP`
2. `DATABASE_URL_STAGING`
3. `DATABASE_URL_PRODUCTION`

Recommended:

- Scope `DATABASE_URL_PRODUCTION` only to `production` environment.
- Require manual reviewers for `production` environment.

---

## 3. Branch protection rules

Protect these branches/patterns:

1. `develop`
2. `release/*`
3. `main` (and/or `master`)

Require status checks:

1. `Validate Code + Migrations`

Recommended additional rules:

1. Require pull requests before merge.
2. Require branch to be up to date.
3. Block direct pushes to `main`/`master`.
4. Enable admin enforcement.

---

## 4. CI behavior by workflow

## A) `gateway-ci.yml` (validation)

Triggers:

- PR and push on `develop`, `release/*`, `main`, `master`.

Runs:

1. install dependencies
2. `pnpm run typecheck`
3. `pnpm run db:check`

`db:check` fails if:

- schema changed but generated migration files are not committed.

It also warns for duplicate migration numeric prefixes.

## B) `gateway-db-migrate.yml` (apply migrations)

Triggers:

- push on `develop`, `release/*`, `main`, `master`
- manual dispatch

Runs:

1. preflight: `typecheck` + `db:check`
2. resolve branch -> environment -> `DATABASE_URL`
3. run `pnpm run migrate`

`pnpm run migrate` uses advisory lock (`scripts/migrate.ts`) so concurrent runners cannot race migrations.

---

## 5. Developer workflow (schema change)

For every DB schema feature:

1. edit schema in `src/database/schema/*`
2. run `pnpm run db:generate`
3. commit all of:
   - schema code changes
   - `drizzle/*.sql`
   - `drizzle/meta/*.json`
4. open PR to `develop`
5. merge only when CI passes

If `db:check` fails locally or in CI:

1. run `pnpm run db:generate`
2. commit changed `drizzle` artifacts
3. re-run checks

---

## 6. Promotion flow (develop -> release -> main)

## Step 1: Feature to develop

- Merge PR into `develop`
- CI validates code + migration drift
- Migration workflow applies to development DB

## Step 2: develop to release branch

- Create/update `release/x.y.z` from `develop`
- Push changes to release branch
- CI validates
- Migration workflow applies to staging DB

## Step 3: release to main/master

- Merge `release/x.y.z` to `main`/`master`
- CI validates again
- Production environment approval (if enabled)
- Migration workflow applies to production DB

---

## 7. Safety rules

1. Never edit old migration SQL files after they are applied in shared envs.
2. Never squash away migration history that has already run outside local.
3. For rollback, create a new forward-fix migration (do not rewrite history).
4. Keep migration ownership in gateway only.

---

## 8. Troubleshooting

## `db:check` fails with drift

Cause:

- schema and committed drizzle artifacts are out of sync.

Fix:

1. run `pnpm run db:generate`
2. commit updated drizzle files

## Migration workflow fails with missing DB secret

Cause:

- required `DATABASE_URL_*` secret not set for target environment.

Fix:

1. add missing secret in GitHub settings
2. re-run failed workflow

## Duplicate migration prefixes warning

Cause:

- two files like `0014_*.sql`.

Fix:

1. keep existing applied history untouched
2. ensure new migrations continue with next clean index

---

## 9. Quick checklist

Before merging any schema PR:

1. `pnpm run db:generate` executed
2. drizzle files committed
3. `pnpm run db:check` passes
4. `pnpm run typecheck` passes
5. PR green on `Validate Code + Migrations`

Before promoting to production:

1. staging branch (`release/*`) green
2. staging migration workflow green
3. production environment approval in place

