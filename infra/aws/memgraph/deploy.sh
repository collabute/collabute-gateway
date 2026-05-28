#!/usr/bin/env bash
# Provision Collabute Memgraph on AWS EC2 (dev + prod).
# Requires: aws cli, authenticated profile, default VPC in us-east-1.
set -euo pipefail

REGION="${AWS_REGION:-us-east-1}"
PROJECT="collabute"
AMI_ID="${MEMGRAPH_AMI_ID:-ami-08e6829e013be2292}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
STATE_FILE="${SCRIPT_DIR}/.state.json"
USER_DATA_FILE="${SCRIPT_DIR}/user-data.sh"

DEV_INSTANCE_TYPE="${DEV_INSTANCE_TYPE:-t3.small}"
PROD_INSTANCE_TYPE="${PROD_INSTANCE_TYPE:-t3.medium}"
DEV_VOLUME_GB="${DEV_VOLUME_GB:-30}"
PROD_VOLUME_GB="${PROD_VOLUME_GB:-50}"

log() { echo "[memgraph-aws] $*" >&2; }

require_cmd() {
  command -v "$1" >/dev/null 2>&1 || { echo "Missing command: $1"; exit 1; }
}

require_cmd aws
require_cmd openssl
require_cmd jq

ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
log "Account: ${ACCOUNT_ID} Region: ${REGION}"

VPC_ID="$(aws ec2 describe-vpcs --filters Name=isDefault,Values=true --query 'Vpcs[0].VpcId' --output text --region "$REGION")"
if [[ "$VPC_ID" == "None" || -z "$VPC_ID" ]]; then
  echo "No default VPC in ${REGION}. Create one or set VPC_ID."
  exit 1
fi

SUBNET_ID="$(aws ec2 describe-subnets --filters "Name=vpc-id,Values=${VPC_ID}" "Name=default-for-az,Values=true" --query 'Subnets[0].SubnetId' --output text --region "$REGION")"

ensure_security_group() {
  local sg_name="${PROJECT}-memgraph"
  local existing
  existing="$(aws ec2 describe-security-groups --filters "Name=group-name,Values=${sg_name}" "Name=vpc-id,Values=${VPC_ID}" --query 'SecurityGroups[0].GroupId' --output text --region "$REGION" 2>/dev/null || true)"
  if [[ "$existing" != "None" && -n "$existing" ]]; then
    echo "$existing"
    return
  fi

  local sg_id
  sg_id="$(aws ec2 create-security-group --group-name "$sg_name" --description "Collabute Memgraph Bolt" --vpc-id "$VPC_ID" --query GroupId --output text --region "$REGION")"
  MEMGRAPH_ALLOWED_CIDRS="${MEMGRAPH_ALLOWED_CIDRS:-}"
  if [[ -z "$MEMGRAPH_ALLOWED_CIDRS" ]]; then
    log "MEMGRAPH_ALLOWED_CIDRS not set; skipping Bolt ingress rules. Set comma-separated CIDRs before exposing Memgraph."
  else
    IFS=',' read -ra CIDRS <<< "$MEMGRAPH_ALLOWED_CIDRS"
    for cidr in "${CIDRS[@]}"; do
      cidr="$(echo "$cidr" | xargs)"
      [[ -z "$cidr" ]] && continue
      aws ec2 authorize-security-group-ingress --group-id "$sg_id" --protocol tcp --port 7687 --cidr "$cidr" --region "$REGION" >/dev/null
      aws ec2 authorize-security-group-ingress --group-id "$sg_id" --protocol tcp --port 7444 --cidr "$cidr" --region "$REGION" >/dev/null
    done
  fi
  aws ec2 create-tags --resources "$sg_id" --tags "Key=Project,Value=${PROJECT}" "Key=Component,Value=memgraph" --region "$REGION" >/dev/null
  echo "$sg_id"
}

ensure_iam_role() {
  local role_name="${PROJECT}-memgraph-ec2"
  if aws iam get-role --role-name "$role_name" >/dev/null 2>&1; then
    echo "$role_name"
    return
  fi

  aws iam create-role \
    --role-name "$role_name" \
    --assume-role-policy-document '{
      "Version": "2012-10-17",
      "Statement": [{
        "Effect": "Allow",
        "Principal": { "Service": "ec2.amazonaws.com" },
        "Action": "sts:AssumeRole"
      }]
    }' >/dev/null

  aws iam attach-role-policy --role-name "$role_name" --policy-arn arn:aws:iam::aws:policy/AmazonSSMManagedInstanceCore
  aws iam put-role-policy --role-name "$role_name" --policy-name memgraph-ssm-read \
    --policy-document "{
      \"Version\": \"2012-10-17\",
      \"Statement\": [{
        \"Effect\": \"Allow\",
        \"Action\": [\"ssm:GetParameter\"],
        \"Resource\": \"arn:aws:ssm:${REGION}:${ACCOUNT_ID}:parameter/collabute/memgraph/*\"
      }]
    }"

  echo "$role_name"
}

ensure_instance_profile() {
  local role_name="$1"
  local profile_name="${PROJECT}-memgraph-ec2"
  if aws iam get-instance-profile --instance-profile-name "$profile_name" >/dev/null 2>&1; then
    echo "$profile_name"
    return
  fi

  aws iam create-instance-profile --instance-profile-name "$profile_name" >/dev/null
  aws iam add-role-to-instance-profile --instance-profile-name "$profile_name" --role-name "$role_name"
  sleep 10
  echo "$profile_name"
}

put_password() {
  local env_name="$1"
  local param="/collabute/memgraph/${env_name}/password"
  local existing
  existing="$(aws ssm get-parameter --name "$param" --with-decryption --query Parameter.Value --output text --region "$REGION" 2>/dev/null || true)"
  if [[ -n "$existing" && "$existing" != "None" ]]; then
    echo "$existing"
    return
  fi
  local password
  password="$(openssl rand -base64 32 | tr -d '/+=' | head -c 40)"
  aws ssm put-parameter --name "$param" --type SecureString --value "$password" --overwrite --region "$REGION" >/dev/null
  echo "$password"
}

ensure_eip() {
  local env_name="$1"
  local instance_id="$2"
  local tag_name="${PROJECT}-memgraph-${env_name}-eip"

  local alloc_id public_ip association_id
  alloc_id="$(aws ec2 describe-addresses --filters "Name=tag:Name,Values=${tag_name}" --query 'Addresses[0].AllocationId' --output text --region "$REGION" 2>/dev/null || true)"

  if [[ "$alloc_id" == "None" || -z "$alloc_id" ]]; then
    alloc_id="$(aws ec2 allocate-address --domain vpc --query AllocationId --output text --region "$REGION")"
    aws ec2 create-tags --resources "$alloc_id" --tags "Key=Name,Value=${tag_name}" "Key=Environment,Value=${env_name}" --region "$REGION" >/dev/null
  fi

  association_id="$(aws ec2 describe-addresses --allocation-ids "$alloc_id" --query 'Addresses[0].AssociationId' --output text --region "$REGION")"
  if [[ "$association_id" == "None" || -z "$association_id" ]]; then
    aws ec2 associate-address --instance-id "$instance_id" --allocation-id "$alloc_id" --region "$REGION" >/dev/null
  fi

  public_ip="$(aws ec2 describe-addresses --allocation-ids "$alloc_id" --query 'Addresses[0].PublicIp' --output text --region "$REGION")"
  echo "$public_ip"
}

launch_env() {
  local env_name="$1"
  local instance_type="$2"
  local volume_gb="$3"
  local sg_id="$4"
  local profile_name="$5"

  local tag_name="${PROJECT}-memgraph-${env_name}"
  local existing_id
  existing_id="$(aws ec2 describe-instances \
    --filters "Name=tag:Name,Values=${tag_name}" "Name=instance-state-name,Values=running,pending,stopped" \
    --query 'Reservations[0].Instances[0].InstanceId' --output text --region "$REGION" 2>/dev/null || true)"

  if [[ "$existing_id" != "None" && -n "$existing_id" ]]; then
    log "${env_name}: instance already exists ${existing_id}"
    local eip
    eip="$(ensure_eip "$env_name" "$existing_id")"
    echo "${existing_id}|${eip}|existing"
    return
  fi

  put_password "$env_name" >/dev/null

  local user_data tag_specs
  user_data="$(sed "s/__MEMGRAPH_ENV__/${env_name}/g; s/__AWS_REGION__/${REGION}/g" "$USER_DATA_FILE" | base64 | tr -d '\n')"
  tag_specs="$(jq -nc \
    --arg name "$tag_name" \
    --arg project "$PROJECT" \
    --arg env "$env_name" \
    --arg vol "${tag_name}-data" \
    '[{"ResourceType":"instance","Tags":[{"Key":"Name","Value":$name},{"Key":"Project","Value":$project},{"Key":"Component","Value":"memgraph"},{"Key":"Environment","Value":$env}]},{"ResourceType":"volume","Tags":[{"Key":"Name","Value":$vol},{"Key":"Environment","Value":$env}]}]')"

  local instance_id
  instance_id="$(aws ec2 run-instances \
    --image-id "$AMI_ID" \
    --instance-type "$instance_type" \
    --subnet-id "$SUBNET_ID" \
    --security-group-ids "$sg_id" \
    --iam-instance-profile "Name=${profile_name}" \
    --block-device-mappings "[{\"DeviceName\":\"/dev/xvda\",\"Ebs\":{\"VolumeSize\":20,\"VolumeType\":\"gp3\",\"DeleteOnTermination\":true}},{\"DeviceName\":\"/dev/sdf\",\"Ebs\":{\"VolumeSize\":${volume_gb},\"VolumeType\":\"gp3\",\"Encrypted\":true,\"DeleteOnTermination\":false}}]" \
    --user-data "$user_data" \
    --tag-specifications "$tag_specs" \
    --query 'Instances[0].InstanceId' --output text --region "$REGION")"

  log "${env_name}: launched ${instance_id}, waiting for running..."
  aws ec2 wait instance-running --instance-ids "$instance_id" --region "$REGION"

  local public_ip
  public_ip="$(ensure_eip "$env_name" "$instance_id")"

  echo "${instance_id}|${public_ip}|new"
}

SG_ID="$(ensure_security_group)"
ROLE_NAME="$(ensure_iam_role)"
PROFILE_NAME="$(ensure_instance_profile "$ROLE_NAME")"

DEV_PASSWORD="$(put_password dev)"
PROD_PASSWORD="$(put_password prod)"

log "Provisioning dev..."
DEV_RESULT="$(launch_env dev "$DEV_INSTANCE_TYPE" "$DEV_VOLUME_GB" "$SG_ID" "$PROFILE_NAME")"
log "Provisioning prod..."
PROD_RESULT="$(launch_env prod "$PROD_INSTANCE_TYPE" "$PROD_VOLUME_GB" "$SG_ID" "$PROFILE_NAME")"

DEV_INSTANCE_ID="${DEV_RESULT%%|*}"
DEV_REST="${DEV_RESULT#*|}"
DEV_PUBLIC_IP="${DEV_REST%%|*}"

PROD_INSTANCE_ID="${PROD_RESULT%%|*}"
PROD_REST="${PROD_RESULT#*|}"
PROD_PUBLIC_IP="${PROD_REST%%|*}"

cat > "$STATE_FILE" <<EOF
{
  "region": "${REGION}",
  "accountId": "${ACCOUNT_ID}",
  "securityGroupId": "${SG_ID}",
  "dev": {
    "instanceId": "${DEV_INSTANCE_ID}",
    "publicIp": "${DEV_PUBLIC_IP}",
    "boltUri": "bolt://${DEV_PUBLIC_IP}:7687",
    "username": "gateway",
    "passwordSsm": "/collabute/memgraph/dev/password"
  },
  "prod": {
    "instanceId": "${PROD_INSTANCE_ID}",
    "publicIp": "${PROD_PUBLIC_IP}",
    "boltUri": "bolt://${PROD_PUBLIC_IP}:7687",
    "username": "gateway",
    "passwordSsm": "/collabute/memgraph/prod/password"
  },
  "railwayCutover": {
    "dev": {
      "GRAPH_DB_PROVIDER": "memgraph",
      "GRAPH_DB_URI": "bolt://${DEV_PUBLIC_IP}:7687",
      "GRAPH_DB_USERNAME": "gateway",
      "GRAPH_DB_PASSWORD": "${DEV_PASSWORD}"
    },
    "prod": {
      "GRAPH_DB_PROVIDER": "memgraph",
      "GRAPH_DB_URI": "bolt://${PROD_PUBLIC_IP}:7687",
      "GRAPH_DB_USERNAME": "gateway",
      "GRAPH_DB_PASSWORD": "${PROD_PASSWORD}"
    }
  }
}
EOF

chmod 600 "$STATE_FILE"

log "Done. State written to ${STATE_FILE}"
log "DEV  bolt://${DEV_PUBLIC_IP}:7687"
log "PROD bolt://${PROD_PUBLIC_IP}:7687"
log "Passwords in SSM + .state.json (gitignored). Wait ~2 min for Memgraph docker pull, then verify."
