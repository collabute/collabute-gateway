# Memgraph AWS ↔ Railway security hardening

## Architecture

Only **collabute-gateway** connects to AWS Memgraph (Bolt `7687`). Meeting/task/communication services do not.

```
Railway collabute-gateway (DEV|PROD)
  └─ static outbound IPs (HA: 3 per environment)
       └─ TCP 7687 ──► AWS EC2 Memgraph (Elastic IP)
```

## One-time setup

### 1. Enable Railway Static Outbound IPs

Required on **collabute-gateway** in **both** DEV and PROD (Railway Pro):

1. Service → **Settings** → **Networking** → **Enable Static IPs** (HA recommended)
2. Or via API: `egressGatewayAssociationCreate` per environment

After enabling, redeploy gateway so outbound traffic uses the static IPs.

Fetch assigned IPs:

```bash
cd infra/aws/memgraph
chmod +x fetch-railway-egress-ips.sh harden-security-group.sh
./fetch-railway-egress-ips.sh
```

### 2. Lock down AWS security group

Add Railway egress `/32` CIDRs **before** removing `0.0.0.0/0`:

```bash
export MEMGRAPH_OPS_CIDRS="YOUR.VPN.IP/32"   # optional: admin / verify.sh access
./harden-security-group.sh
```

This script:

1. Allows TCP `7687` and `7444` from Railway static IPs (+ ops CIDRs)
2. Revokes `0.0.0.0/0` on those ports
3. Records CIDRs in `.state.json` (`railwayEgressCidrs`)

### 3. Redeploy gateway (if static IPs were just enabled)

```bash
railway redeploy --service collabute-gateway -e DEV
railway redeploy --service collabute-gateway -e PROD
```

### 4. Verify

```bash
./verify.sh

# From Railway logs:
railway logs --service collabute-gateway -e PROD --lines 50 | rg Memgraph
```

Expect: `Memgraph connected successfully`.

## When Railway static IPs change

Static IPs change if you:

- Move the service to a different Railway region
- Upgrade HA static IP allocation

**Workflow:** fetch new IPs → `./harden-security-group.sh` → redeploy gateway.

## New environment checklist

| Step | Action |
|------|--------|
| 1 | Enable static IPs on gateway in that Railway environment |
| 2 | `./fetch-railway-egress-ips.sh` |
| 3 | `./harden-security-group.sh` |
| 4 | Redeploy gateway |
| 5 | `./verify.sh` |

## Ports

| Port | Purpose |
|------|---------|
| 7687 | Bolt (gateway — **required**) |
| 7444 | Memgraph monitoring. No longer published by the container; the allowlist rule can be removed. |

## Do not

- Leave `0.0.0.0/0` on Bolt in production
- Whitelist only one of DEV/PROD IP sets (environments use different regions/IPs)
- Rely on dynamic Railway egress without static IPs enabled

## Bolt TLS

Bolt traffic crosses the public internet, so it is encrypted with a certificate
signed by a private CA and pinned in the gateway.

1. Merge and deploy the gateway release that reads `GRAPH_DB_CA_CERT`. Without
   the variable, the gateway still connects in plaintext, so this deploy is safe.
2. On the instance (SSM Session Manager or EC2 Instance Connect):
   `sudo bash enable-tls.sh <elastic-ip>`. It restarts Memgraph with TLS, checks
   the certificate against the IP, and prints the CA certificate as base64.
   From this point plaintext clients cannot connect.
3. Immediately set `GRAPH_DB_CA_CERT` to that value on `collabute-gateway` and
   `collabute-cron` in the same Railway environment. Railway redeploys both.
4. Expect `Memgraph connected successfully (bolt://..., TLS on)` in the gateway logs.

`GRAPH_DB_URI` stays `bolt://<elastic-ip>:7687`; the driver turns TLS on from the
CA variable. The CA key is deleted after signing, so rotating the certificate
means re-running the script and updating `GRAPH_DB_CA_CERT`. The server
certificate is valid for 825 days.

Rollback: `sudo bash enable-tls.sh <elastic-ip> --disable`, then remove
`GRAPH_DB_CA_CERT` from both services.

