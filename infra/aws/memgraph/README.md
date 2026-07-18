# Memgraph on AWS (EC2 + EBS)

Persistent Memgraph for Collabute context graph. Railway apps stay on Railway; graph storage is on AWS EC2.

## Provision

```bash
cd infra/aws/memgraph
chmod +x deploy.sh verify.sh
export MEMGRAPH_ALLOWED_CIDRS="203.0.113.0/32,198.51.100.0/24"  # Railway egress + ops VPN
./deploy.sh
```

Creates:
- **dev** — `t3.small`, 30GB gp3 EBS
- **prod** — `t3.medium`, 50GB gp3 EBS
- Elastic IPs, security group (7687/7444 when CIDRs set), SSM passwords
- State file `.state.json` (gitignored; SSM paths only — no plaintext passwords)

## Verify

Wait ~2 minutes after deploy for Docker pull, then:

```bash
./verify.sh
```

## Security hardening (Railway ↔ AWS)

Memgraph Bolt must **not** stay open to `0.0.0.0/0` in production.

1. Enable **Static Outbound IPs** on `collabute-gateway` and `collabute-cron` (DEV + PROD) in Railway Settings → Networking.
2. Redeploy gateway and cron after enabling static IPs.
3. Lock the AWS security group:

```bash
export MEMGRAPH_OPS_CIDRS="YOUR.VPN.OR.HOME.IP/32"  # optional admin access
./fetch-railway-egress-ips.sh
./harden-security-group.sh
```

See [SECURITY.md](./SECURITY.md) for the full runbook.

## Gateway variables (DEV first)

From `.state.json` → `railwayCutover.dev`, set on **collabute-gateway** DEV:

| Variable | Value |
|----------|-------|
| `GRAPH_DB_URI` | `bolt://<dev-eip>:7687` |
| `GRAPH_DB_USERNAME` | `gateway` |
| `GRAPH_DB_PASSWORD` | from SSM or `.state.json` |

Redeploy gateway. Repeat for PROD after verified.

## Copy graph between Bolt endpoints

Use `migrate-graph.ts` to copy nodes/relationships between any two Bolt URIs (e.g. dev → prod on AWS):

```bash
cd ../../..  # collabute-gateway root
SOURCE_URI=bolt://... SOURCE_USER=... SOURCE_PASSWORD=... \
TARGET_URI=bolt://... TARGET_USER=... TARGET_PASSWORD=... \
pnpm tsx infra/aws/memgraph/migrate-graph.ts
```

Compare node counts before cutover. Gateway re-runs `initializeSchema()` on connect.

## Notes

- Bootstrap sets `chown 101:101 /data/memgraph` before Docker start — without this, bind-mounted EBS causes Memgraph crash loops.
- Restrict security group 7687 to Railway static outbound IPs + ops CIDRs (see `harden-security-group.sh`).
- S3 backup cron: future work via `collabute-cron`.
