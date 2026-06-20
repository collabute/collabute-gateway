#!/usr/bin/env bash
# Restrict Memgraph AWS security group to Railway static egress + optional ops CIDRs.
#
# Usage:
#   export MEMGRAPH_OPS_CIDRS="203.0.113.10/32"   # optional: VPN / admin IP
#   ./fetch-railway-egress-ips.sh                   # inspect Railway IPs
#   ./harden-security-group.sh
#
# Safe order: add allow rules first, then revoke 0.0.0.0/0.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_FILE="${SCRIPT_DIR}/.state.json"
REGION="${AWS_REGION:-us-east-1}"
PORTS=(7687 7444)

log() { echo "[memgraph-harden] $*" >&2; }

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || { echo "Missing command: $1"; exit 1; }
}

require_cmd aws
require_cmd jq

if [[ ! -f "$STATE_FILE" ]]; then
  echo "Missing ${STATE_FILE}. Run deploy.sh first."
  exit 1
fi

SG_ID="$(jq -r .securityGroupId "$STATE_FILE")"
if [[ -z "$SG_ID" || "$SG_ID" == "null" ]]; then
  echo "securityGroupId missing from ${STATE_FILE}"
  exit 1
fi

RAILWAY_CIDRS="${MEMGRAPH_RAILWAY_CIDRS:-$("${SCRIPT_DIR}/fetch-railway-egress-ips.sh")}"
OPS_CIDRS="${MEMGRAPH_OPS_CIDRS:-}"

ALL_CIDRS=()
IFS=',' read -ra RAILWAY_PARTS <<< "$RAILWAY_CIDRS"
for cidr in "${RAILWAY_PARTS[@]}"; do
  cidr="$(echo "$cidr" | xargs)"
  [[ -n "$cidr" ]] && ALL_CIDRS+=("$cidr")
done

if [[ -n "$OPS_CIDRS" ]]; then
  IFS=',' read -ra OPS_PARTS <<< "$OPS_CIDRS"
  for cidr in "${OPS_PARTS[@]}"; do
    cidr="$(echo "$cidr" | xargs)"
    [[ -n "$cidr" ]] && ALL_CIDRS+=("$cidr")
  done
fi

if [[ "${#ALL_CIDRS[@]}" -eq 0 ]]; then
  echo "No CIDRs to apply. Set MEMGRAPH_RAILWAY_CIDRS or enable Railway static IPs."
  exit 1
fi

log "Security group: ${SG_ID}"
log "Allowing CIDRs: ${ALL_CIDRS[*]}"

authorize_cidr() {
  local port="$1"
  local cidr="$2"
  if aws ec2 authorize-security-group-ingress \
    --group-id "$SG_ID" \
    --protocol tcp \
    --port "$port" \
    --cidr "$cidr" \
    --region "$REGION" >/dev/null 2>&1; then
    log "Added ${cidr} -> tcp/${port}"
  else
    log "Rule already present or skipped: ${cidr} -> tcp/${port}"
  fi
}

revoke_open_world() {
  local port="$1"
  if aws ec2 revoke-security-group-ingress \
    --group-id "$SG_ID" \
    --protocol tcp \
    --port "$port" \
    --cidr "0.0.0.0/0" \
    --region "$REGION" >/dev/null 2>&1; then
    log "Revoked 0.0.0.0/0 -> tcp/${port}"
  else
    log "No 0.0.0.0/0 rule on tcp/${port} (already restricted)"
  fi
}

for port in "${PORTS[@]}"; do
  for cidr in "${ALL_CIDRS[@]}"; do
    authorize_cidr "$port" "$cidr"
  done
done

for port in "${PORTS[@]}"; do
  revoke_open_world "$port"
done

TMP_STATE="$(mktemp)"
jq \
  --arg railway "$(IFS=','; echo "${ALL_CIDRS[*]}")" \
  --arg hardenedAt "$(date -u +"%Y-%m-%dT%H:%M:%SZ")" \
  '. + {
    railwayEgressCidrs: ($railway | split(",") | map(select(length > 0))),
    securityGroupHardenedAt: $hardenedAt
  }' "$STATE_FILE" > "$TMP_STATE"
mv "$TMP_STATE" "$STATE_FILE"
chmod 600 "$STATE_FILE"

log "Done. Current ingress:"
aws ec2 describe-security-groups \
  --group-ids "$SG_ID" \
  --query 'SecurityGroups[0].IpPermissions[?FromPort==`7687` || FromPort==`7444`]' \
  --output json \
  --region "$REGION"
