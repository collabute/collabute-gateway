#!/bin/sh
# Production startup script (ECS on PROD, docker compose on DEV).
# Every gateway container runs the advisory-lock-protected migration before
# accepting traffic, so releases stay migration-safe. Concurrent containers
# wait on the lock; only one applies pending migrations.
set -e
node --import tsx scripts/migrate.ts
exec node dist/main.js
