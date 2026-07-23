#!/bin/sh
# Production startup script.
# Railway pre-deploy containers cannot reach the production Neon endpoint from
# every region. Run the advisory-lock-protected migration from the replica
# network before accepting traffic so releases remain migration-safe.
set -e
node --import tsx scripts/migrate.ts
exec node dist/main.js
