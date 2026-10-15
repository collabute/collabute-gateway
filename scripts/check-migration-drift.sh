#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

if [[ ! -d "drizzle" ]]; then
  echo "drizzle directory not found"
  exit 1
fi

echo "Checking migration drift against schema..."
pnpm run db:generate

if ! git diff --quiet -- drizzle drizzle/meta; then
  echo ""
  echo "Schema/migration drift detected."
  echo "Run 'pnpm run db:generate' and commit updated drizzle files."
  echo ""
  git --no-pager diff -- drizzle drizzle/meta
  exit 1
fi

duplicates="$(find drizzle -maxdepth 1 -type f -name '*.sql' | sed -E 's#^.*/([0-9]{4})_.*$#\1#' | sort | uniq -d || true)"
if [[ -n "$duplicates" ]]; then
  echo "warning: duplicate migration numeric prefixes detected: $duplicates"
  echo "warning: this is currently informational, but avoid introducing new duplicates."
fi

# Two snapshots with the same parent (a stale generate left behind) make the
# next db:generate diff against the wrong schema.
pnpm exec drizzle-kit check

pnpm run db:doctor

echo "Migration drift check passed."
