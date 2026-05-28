#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GATEWAY_DIR="$(cd "${SCRIPT_DIR}/../../.." && pwd)"
STATE_FILE="${SCRIPT_DIR}/.state.json"

TARGET_URI="$(jq -r '.prod.boltUri' "$STATE_FILE")"
TARGET_PASSWORD="$(jq -r '.railwayCutover.prod.GRAPH_DB_PASSWORD' "$STATE_FILE")"
B64="$(base64 < "${GATEWAY_DIR}/scripts/migrate-graph-aws.cjs" | tr -d '\n')"

cd "$GATEWAY_DIR"
railway environment PROD >/dev/null

railway ssh -s collabute-gateway -e PROD -- sh -c "
echo '${B64}' | base64 -d > /tmp/migrate-graph-aws.cjs
cd /app
export NODE_PATH=/app/node_modules
export SOURCE_URI=\"\$GRAPH_DB_URI\"
export SOURCE_USER=\"\$GRAPH_DB_USERNAME\"
export SOURCE_PASSWORD=\"\$GRAPH_DB_PASSWORD\"
export TARGET_URI='${TARGET_URI}'
export TARGET_USER='gateway'
export TARGET_PASSWORD='${TARGET_PASSWORD}'
node /tmp/migrate-graph-aws.cjs
"
