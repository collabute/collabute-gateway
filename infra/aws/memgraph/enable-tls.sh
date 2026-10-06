#!/bin/bash
# Turn on Bolt TLS for the Memgraph container on this host, or turn it off again.
#
# Run on the EC2 instance as root (SSM Session Manager or EC2 Instance Connect):
#   sudo bash enable-tls.sh <elastic-ip>             # enable, or rotate the server certificate
#   sudo bash enable-tls.sh <elastic-ip> --disable   # roll back to plaintext Bolt
#
# Each run creates a new private CA, signs a server certificate for the IP, and
# deletes the CA key, so no signing key stays on the host. The server key lives on
# the encrypted EBS data volume. The script prints the CA certificate as base64;
# set that as GRAPH_DB_CA_CERT on collabute-gateway and collabute-cron (rotation
# means re-running this and updating that variable). GRAPH_DB_URI stays bolt://.
set -euo pipefail

PUBLIC_IP="${1:?usage: enable-tls.sh <elastic-ip> [--disable]}"
MODE="${2:-enable}"

CONTAINER="${MEMGRAPH_CONTAINER:-memgraph}"
IMAGE="${MEMGRAPH_IMAGE:-memgraph/memgraph-mage:3.9.0}"
DATA_DIR="${MEMGRAPH_DATA_DIR:-/data/memgraph}"
BOLT_PORT="${MEMGRAPH_BOLT_PORT:-7687}"
TLS_DIR="${DATA_DIR}/tls"
CONTAINER_TLS_DIR=/var/lib/memgraph/tls
SERVER_CERT_DAYS=825

# Reuse the credentials of the running container so this script does not need SSM access.
container_env() {
  docker inspect "$CONTAINER" --format '{{range .Config.Env}}{{println .}}{{end}}' |
    sed -n "s/^$1=//p"
}
MG_USER="$(container_env MEMGRAPH_USER)"
MG_PASSWORD="$(container_env MEMGRAPH_PASSWORD)"
if [ -z "$MG_USER" ] || [ -z "$MG_PASSWORD" ]; then
  echo "ERROR: could not read MEMGRAPH_USER/MEMGRAPH_PASSWORD from container ${CONTAINER}" >&2
  exit 1
fi

tls_flags=()
if [ "$MODE" = "--disable" ]; then
  echo "Disabling Bolt TLS"
else
  mkdir -p "$TLS_DIR"
  chmod 700 "$TLS_DIR"
  work="$(mktemp -d)"
  openssl req -x509 -newkey rsa:4096 -nodes -sha256 -days 3650 \
    -keyout "$work/ca.key" -out "$TLS_DIR/ca.crt" \
    -subj "/O=Collabute AI Inc/CN=Collabute Memgraph CA" 2>/dev/null

  ext="$work/server.ext"
  printf '%s\n' \
    "subjectAltName=IP:${PUBLIC_IP}" \
    "basicConstraints=CA:FALSE" \
    "keyUsage=digitalSignature,keyEncipherment" \
    "extendedKeyUsage=serverAuth" >"$ext"
  openssl req -newkey rsa:2048 -nodes -sha256 \
    -keyout "$TLS_DIR/server.key" -out "$work/server.csr" \
    -subj "/O=Collabute AI Inc/CN=${PUBLIC_IP}" 2>/dev/null
  openssl x509 -req -sha256 -days "$SERVER_CERT_DAYS" \
    -in "$work/server.csr" -CA "$TLS_DIR/ca.crt" -CAkey "$work/ca.key" -set_serial "0x$(openssl rand -hex 16)" \
    -extfile "$ext" -out "$TLS_DIR/server.crt" 2>/dev/null
  rm -rf "$work"

  chmod 600 "$TLS_DIR/server.key"
  if [ "$(id -u)" = 0 ]; then
    # Memgraph runs as uid 101 and refuses to start if anything in its data
    # directory is owned by another user.
    chown -R 101:101 "$TLS_DIR"
  fi

  tls_flags=(
    "--bolt-cert-file=${CONTAINER_TLS_DIR}/server.crt"
    "--bolt-key-file=${CONTAINER_TLS_DIR}/server.key"
  )
  echo "Enabling Bolt TLS for ${PUBLIC_IP}"
fi

# --storage-snapshot-on-exit writes a snapshot on stop, so no data is lost.
docker stop --time 120 "$CONTAINER" >/dev/null
docker rm "$CONTAINER" >/dev/null
# Only Bolt is published. The monitoring port (7444) is not used by the platform.
docker run -d \
  --name "$CONTAINER" \
  --restart unless-stopped \
  -p "${BOLT_PORT}:7687" \
  -v "${DATA_DIR}:/var/lib/memgraph" \
  -e MEMGRAPH_USER="$MG_USER" \
  -e MEMGRAPH_PASSWORD="$MG_PASSWORD" \
  "$IMAGE" \
  --bolt-address=0.0.0.0 \
  --storage-snapshot-interval-sec=300 \
  --storage-snapshot-on-exit=true \
  "${tls_flags[@]}" >/dev/null

echo "Waiting for Memgraph to accept connections on port ${BOLT_PORT}..."
for _ in $(seq 1 120); do
  if (exec 3<>"/dev/tcp/127.0.0.1/${BOLT_PORT}") 2>/dev/null; then break; fi
  sleep 2
done

if [ "$MODE" = "--disable" ]; then
  echo "Memgraph is back on plaintext Bolt. Remove GRAPH_DB_CA_CERT from the gateway and cron."
  exit 0
fi

# Prove the listener serves the new certificate and that it verifies for the public IP.
verify="$(echo | openssl s_client -connect "127.0.0.1:${BOLT_PORT}" \
  -CAfile "$TLS_DIR/ca.crt" -verify_ip "$PUBLIC_IP" -verify_return_error 2>&1 || true)"
if ! grep -q "Verify return code: 0 (ok)" <<<"$verify"; then
  echo "ERROR: TLS verification failed:" >&2
  grep -E "verify|error" <<<"$verify" >&2 || true
  exit 1
fi
echo "TLS verified for ${PUBLIC_IP}. Server certificate expires $(openssl x509 -enddate -noout -in "$TLS_DIR/server.crt" | cut -d= -f2)."
echo
echo "Set this as GRAPH_DB_CA_CERT on collabute-gateway and collabute-cron:"
base64 <"$TLS_DIR/ca.crt" | tr -d '\n'
echo
