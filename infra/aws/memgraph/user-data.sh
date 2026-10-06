#!/bin/bash
# Memgraph EC2 bootstrap
exec > /var/log/memgraph-bootstrap.log 2>&1
set -ex

ENV_NAME="__MEMGRAPH_ENV__"
REGION="__AWS_REGION__"
SSM_PARAM="/collabute/memgraph/${ENV_NAME}/password"

sysctl -w vm.max_map_count=524288
echo "vm.max_map_count=524288" > /etc/sysctl.d/99-memgraph.conf

dnf install -y docker aws-cli
systemctl enable --now docker

DATA_DEV=""
for _ in $(seq 1 90); do
  for dev in /dev/nvme1n1 /dev/xvdf /dev/sdf; do
    if [ -b "$dev" ]; then DATA_DEV="$dev"; break 2; fi
  done
  sleep 5
done

if [ -z "$DATA_DEV" ]; then
  echo "ERROR: data volume not found after wait"
  lsblk
  exit 1
fi

if ! blkid "$DATA_DEV" >/dev/null 2>&1; then
  mkfs.ext4 -F "$DATA_DEV"
fi

mkdir -p /data/memgraph
UUID="$(blkid -s UUID -o value "$DATA_DEV")"
if ! grep -q "$UUID" /etc/fstab; then
  echo "UUID=$UUID /data/memgraph ext4 defaults,nofail 0 2" >> /etc/fstab
fi
mount -a
chown -R 101:101 /data/memgraph

MG_PASSWORD="$(aws ssm get-parameter --name "$SSM_PARAM" --with-decryption --query Parameter.Value --output text --region "$REGION")"

docker pull memgraph/memgraph-mage:3.9.0
docker rm -f memgraph 2>/dev/null || true

# Keep Bolt TLS on if enable-tls.sh has already issued a certificate on this volume.
TLS_FLAGS=()
if [ -f /data/memgraph/tls/server.crt ] && [ -f /data/memgraph/tls/server.key ]; then
  TLS_FLAGS=(
    --bolt-cert-file=/var/lib/memgraph/tls/server.crt
    --bolt-key-file=/var/lib/memgraph/tls/server.key
  )
fi

docker run -d \
  --name memgraph \
  --restart unless-stopped \
  -p 7687:7687 \
  -v /data/memgraph:/var/lib/memgraph \
  -e MEMGRAPH_USER=gateway \
  -e MEMGRAPH_PASSWORD="$MG_PASSWORD" \
  memgraph/memgraph-mage:3.9.0 \
  --bolt-address=0.0.0.0 \
  --storage-snapshot-interval-sec=300 \
  --storage-snapshot-on-exit=true \
  "${TLS_FLAGS[@]}"

echo "Memgraph ${ENV_NAME} ready on port 7687"
