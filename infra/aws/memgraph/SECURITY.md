# Memgraph security hardening

## Architecture

Only **collabute-gateway** (and the gateway `cron` job) connect to AWS Memgraph (Bolt `7687`). Meeting/task/communication services do not.

```
PROD gateway / cron (ECS Fargate, private subnets)
  └─ NAT gateway egress 54.204.209.71
       └─ TCP 7687 ──► AWS EC2 Memgraph PROD (Elastic IP)

DEV gateway / cron (docker compose on one EC2 host)
  └─ host egress 54.197.191.150
       └─ TCP 7687 ──► AWS EC2 Memgraph DEV (Elastic IP)
```

Both egress IPs are fixed Elastic IPs owned by the `collabute-infra` CDK stacks.

## One-time setup

### 1. Lock down AWS security group

`harden-security-group.sh` adds the allow rules **before** removing `0.0.0.0/0`:

```bash
cd infra/aws/memgraph
export MEMGRAPH_OPS_CIDRS="YOUR.VPN.IP/32"   # optional: admin / verify.sh access
./harden-security-group.sh
```

This script:

1. Allows TCP `7687` and `7444` from the app egress IPs (`MEMGRAPH_APP_CIDRS`,
   default `54.204.209.71/32,54.197.191.150/32`) plus ops CIDRs
2. Revokes `0.0.0.0/0` on those ports
3. Records CIDRs in `.state.json` (`allowedIngressCidrs`)

It only adds rules. Revoke stale CIDRs (for example old egress IPs) by hand with
`aws ec2 revoke-security-group-ingress`.

### 2. Verify

```bash
./verify.sh

# PROD gateway logs (CloudWatch):
aws logs tail /collabute/prod/gateway --since 15m | rg Memgraph
# DEV gateway logs (on the DEV host, via SSM Session Manager):
docker logs collabute-gateway-1 2>&1 | rg Memgraph
```

Expect: `Memgraph connected successfully`.

## When egress IPs change

The egress IPs only change if the NAT gateway Elastic IP (PROD) or the DEV host
Elastic IP is replaced in `collabute-infra`.

**Workflow:** `MEMGRAPH_APP_CIDRS=<new>/32,... ./harden-security-group.sh` → revoke the old CIDRs → `./verify.sh`.

## New environment checklist

| Step | Action |
|------|--------|
| 1 | Find the environment's fixed egress IP (NAT gateway or host Elastic IP) |
| 2 | `MEMGRAPH_APP_CIDRS=... ./harden-security-group.sh` |
| 3 | Set `GRAPH_DB_*` in the gateway and cron SSM config, redeploy |
| 4 | `./verify.sh` |

## Ports

| Port | Purpose |
|------|---------|
| 7687 | Bolt (gateway — **required**) |
| 7444 | Memgraph monitoring. No longer published by the container; the allowlist rule can be removed. |

## Do not

- Leave `0.0.0.0/0` on Bolt in production
- Whitelist only one of the DEV/PROD egress IPs (each environment has its own)

## Bolt TLS

Bolt traffic crosses the public internet, so it is encrypted with a certificate
signed by a private CA and pinned in the gateway.

1. Merge and deploy the gateway release that reads `GRAPH_DB_CA_CERT`. Without
   the variable, the gateway still connects in plaintext, so this deploy is safe.
2. On the instance (SSM Session Manager or EC2 Instance Connect):
   `sudo bash enable-tls.sh <elastic-ip>`. It restarts Memgraph with TLS, checks
   the certificate against the IP, and prints the CA certificate as base64.
   From this point plaintext clients cannot connect.
3. Immediately set `GRAPH_DB_CA_CERT` to that value for `gateway` and `cron` in
   the same environment (`scripts/ssm-secret.sh <env> GRAPH_DB_CA_CERT gateway,cron`
   in `collabute-infra`), then redeploy (PROD: force a new ECS deployment of
   `gateway`; DEV: `collabute-deploy all` on the host).
4. Expect `Memgraph connected successfully (bolt://..., TLS on)` in the gateway logs.

`GRAPH_DB_URI` stays `bolt://<elastic-ip>:7687`; the driver turns TLS on from the
CA variable. The CA key is deleted after signing, so rotating the certificate
means re-running the script and updating `GRAPH_DB_CA_CERT`. The server
certificate is valid for 825 days.

Rollback: `sudo bash enable-tls.sh <elastic-ip> --disable`, then remove
`GRAPH_DB_CA_CERT` from both processes.
