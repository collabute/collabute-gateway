#!/bin/sh
# Bootstrap script: run migrations then start the app.
# Using exec ensures the app becomes PID 1, so Railway/Docker capture logs correctly.
set -e
bun run scripts/migrate.ts
exec bun dist/src/main.js
