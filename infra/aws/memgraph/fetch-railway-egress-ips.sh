#!/usr/bin/env bash
# Print /32 CIDRs for Collabute Railway static outbound IPs (gateway + cron, DEV + PROD).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RAILWAY_API="${RAILWAY_API:-${HOME}/.agents/skills/use-railway/scripts/railway-api.sh}"

if [[ ! -f "$RAILWAY_API" ]]; then
  echo "Missing Railway API helper at ${RAILWAY_API}" >&2
  exit 1
fi

GATEWAY_SERVICE_ID="${RAILWAY_GATEWAY_SERVICE_ID:-27671f0a-40d0-4650-a1b5-feaeb3239f11}"
CRON_SERVICE_ID="${RAILWAY_CRON_SERVICE_ID:-02648e9d-d5d6-4112-b483-90910c610da5}"
DEV_ENV_ID="${RAILWAY_DEV_ENV_ID:-cb59a6ee-b465-4517-a740-72a74c0eb55b}"
PROD_ENV_ID="${RAILWAY_PROD_ENV_ID:-701593fe-418c-415e-b0d5-26bae67fd65d}"

fetch_ips() {
  local environment_id="$1"
  local service_id="$2"
  bash "$RAILWAY_API" \
    'query($environmentId: String!, $serviceId: String!) { egressGateways(environmentId: $environmentId, serviceId: $serviceId) { ipv4 } }' \
    "{\"environmentId\":\"${environment_id}\",\"serviceId\":\"${service_id}\"}" \
    | jq -r '.data.egressGateways[].ipv4 // empty'
}

UNIQUE_IPS="$(
  {
    fetch_ips "$DEV_ENV_ID" "$GATEWAY_SERVICE_ID"
    fetch_ips "$PROD_ENV_ID" "$GATEWAY_SERVICE_ID"
    fetch_ips "$DEV_ENV_ID" "$CRON_SERVICE_ID"
    fetch_ips "$PROD_ENV_ID" "$CRON_SERVICE_ID"
  } | sort -u
)"

if [[ -z "$UNIQUE_IPS" ]]; then
  echo "No Railway static egress IPs found. Enable Static Outbound IPs on collabute-gateway and collabute-cron (DEV + PROD) first." >&2
  exit 1
fi

CIDRS=""
while IFS= read -r ip; do
  [[ -z "$ip" ]] && continue
  if [[ -n "$CIDRS" ]]; then
    CIDRS+=","
  fi
  CIDRS+="${ip}/32"
done <<< "$UNIQUE_IPS"

echo "$CIDRS"
