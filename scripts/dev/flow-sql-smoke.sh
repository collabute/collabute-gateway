#!/usr/bin/env bash
# Throwaway-sandbox runner for flow-sql-smoke.ts: local Postgres only, never a shared DB.
set -euo pipefail
cd "$(dirname "$0")/../.."
trap 'rm -f .flow-smoke.drizzle.config.ts' EXIT
# Linux sandboxes only: it apt-installs and runs its own Postgres. Nothing here reads .env files.
[[ "$(uname)" == Linux ]] || { echo "Run this in a throwaway Linux sandbox (boat run), not locally"; exit 1; }
unset DATABASE_URL MIGRATION_DATABASE_URL DATABASE_AUDIT_URL PROD_DATABASE_AUDIT_URL DIRECT_URL
export DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/flowtest
[[ "$DATABASE_URL" == *127.0.0.1* ]] || exit 1

if ! command -v pg_ctlcluster >/dev/null 2>&1 && ! command -v psql >/dev/null 2>&1; then
  sudo apt-get update -qq >/dev/null
  sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq postgresql >/dev/null
fi
# Migrations need pgvector.
PG_MAJOR="$(ls /etc/postgresql | sort -n | tail -1)"
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "postgresql-${PG_MAJOR}-pgvector" >/dev/null
sudo service postgresql start || sudo pg_ctlcluster "$(ls /etc/postgresql)" main start
for _ in $(seq 1 30); do sudo -u postgres psql -qc 'select 1' >/dev/null 2>&1 && break; sleep 1; done
sudo -u postgres psql -qc "alter user postgres password 'postgres'"
sudo -u postgres psql -qc 'drop database if exists flowtest'
sudo -u postgres psql -qc 'create database flowtest'
sudo -u postgres psql -At -c 'select version()'

corepack enable >/dev/null 2>&1 || true
pnpm install --frozen-lockfile --reporter=silent
[[ "$DATABASE_URL" == *127.0.0.1* ]] || exit 1
# The migration chain doesn't replay on an empty database (0014's allowed_roles type
# change trips on the column default), so build the current schema with drizzle-kit push.
sudo -u postgres psql -q -d flowtest -c 'create extension if not exists vector'
cat > .flow-smoke.drizzle.config.ts <<CONFIG
import { defineConfig } from 'drizzle-kit';
export default defineConfig({
  schema: '$PWD/src/database/schema/index.ts',
  dialect: 'postgresql',
  dbCredentials: { url: '$DATABASE_URL' },
  strict: false,
  verbose: false,
});
CONFIG
pnpm exec drizzle-kit push --force --config .flow-smoke.drizzle.config.ts > /tmp/push.log 2>&1 || { tail -40 /tmp/push.log; exit 1; }
grep -iE "error|warn" /tmp/push.log | head -5 || true
sudo -u postgres psql -At -d flowtest -c "select count(*) || ' tables' from information_schema.tables where table_schema = 'public'"
# The Flow migrations must replay cleanly over the current schema (they're idempotent).
for f in drizzle/0139_growth_referral_switch.sql drizzle/0141_spicy_captain_britain.sql; do
  PGPASSWORD=postgres psql -q -v ON_ERROR_STOP=1 -h 127.0.0.1 -U postgres -d flowtest -f "$f" >/dev/null && echo "replayed $f"
done
pnpm exec tsx scripts/dev/flow-sql-smoke.ts
