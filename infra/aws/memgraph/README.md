# Memgraph on AWS (EC2 + EBS)

Persistent Memgraph for Collabute context graph. The apps run on AWS (PROD on ECS Fargate, DEV on one EC2 host, CDK in `collabute-infra`); graph storage is on separate EC2 instances defined here.

## Provision

```bash
cd infra/aws/memgraph
chmod +x deploy.sh verify.sh
export MEMGRAPH_ALLOWED_CIDRS="54.204.209.71/32,54.197.191.150/32"  # app egress (PROD NAT, DEV host) + ops VPN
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

## Security hardening

Memgraph Bolt must **not** stay open to `0.0.0.0/0` in production.

The gateway and cron reach Memgraph from two fixed egress IPs:

- PROD (ECS Fargate, private subnets) → NAT gateway `54.204.209.71`
- DEV (single EC2 host) → host IP `54.197.191.150`

Lock the AWS security group to those (the script's default) plus any ops CIDRs:

```bash
export MEMGRAPH_OPS_CIDRS="YOUR.VPN.OR.HOME.IP/32"  # optional admin access
./harden-security-group.sh
```

See [SECURITY.md](./SECURITY.md) for the full runbook.

## Gateway variables (DEV first)

From `.state.json` → `gatewayEnv.dev`, set in the DEV gateway and cron SSM config (`/collabute/dev/gateway/`, `/collabute/dev/cron/`) with `scripts/ssm-secret.sh` in `collabute-infra`:

| Variable | Value |
|----------|-------|
| `GRAPH_DB_URI` | `bolt://<dev-eip>:7687` |
| `GRAPH_DB_USERNAME` | `gateway` |
| `GRAPH_DB_PASSWORD` | from SSM or `.state.json` |

Redeploy (DEV: `collabute-deploy all` on the host). Repeat for PROD after verified (`aws ecs update-service --cluster collabute-prod --service gateway --force-new-deployment`, same for `cron` on its next run).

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
- Restrict security group 7687 to the AWS app egress IPs (PROD NAT `54.204.209.71`, DEV host `54.197.191.150`) + ops CIDRs (see `harden-security-group.sh`).
- S3 backup cron: future work via `collabute-cron`.
