#!/usr/bin/env bash
# Verify Memgraph Bolt connectivity for dev/prod AWS instances.
# With Bolt TLS on, point MEMGRAPH_CA_CERT_FILE at the CA printed by enable-tls.sh.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_FILE="${SCRIPT_DIR}/.state.json"
GATEWAY_DIR="$(cd "${SCRIPT_DIR}/../../.." && pwd)"

if [[ ! -f "$STATE_FILE" ]]; then
  echo "Missing ${STATE_FILE}. Run deploy.sh first."
  exit 1
fi

REGION="$(jq -r .region "$STATE_FILE")"

check_env() {
  local env_name="$1"
  local uri username param
  uri="$(jq -r ".${env_name}.boltUri" "$STATE_FILE")"
  username="$(jq -r ".${env_name}.username" "$STATE_FILE")"
  param="$(jq -r ".${env_name}.passwordSsm" "$STATE_FILE")"
  local password
  password="$(aws ssm get-parameter --name "$param" --with-decryption --query Parameter.Value --output text --region "$REGION")"

  echo "Checking ${env_name} at ${uri}..."
  cd "$GATEWAY_DIR"
  pnpm exec tsx -e "
    import neo4j from 'neo4j-driver';
    const caFile = process.env.MEMGRAPH_CA_CERT_FILE;
    const tls = caFile
      ? { encrypted: 'ENCRYPTION_ON', trust: 'TRUST_CUSTOM_CA_SIGNED_CERTIFICATES', trustedCertificates: [caFile] }
      : {};
    const driver = neo4j.driver('${uri}', neo4j.auth.basic('${username}', '${password}'), tls);
    const session = driver.session();
    try {
      const r = await session.run('RETURN 1 AS ok');
      const count = await session.run('MATCH (n) RETURN count(n) AS c');
      console.log('${env_name}: OK', r.records[0].get('ok'), 'nodes=', count.records[0].get('c').toNumber());
    } finally {
      await session.close();
      await driver.close();
    }
  "
}

check_env dev
check_env prod
echo "All checks passed."
