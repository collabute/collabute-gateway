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
| 7444 | Memgraph monitoring (optional; same allowlist) |

## Do not

- Leave `0.0.0.0/0` on Bolt in production
- Whitelist only one of DEV/PROD IP sets (environments use different regions/IPs)
- Rely on dynamic Railway egress without static IPs enabled
