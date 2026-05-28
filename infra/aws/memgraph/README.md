# Memgraph on AWS (EC2 + EBS)

Persistent Memgraph for Collabute context graph. Railway apps stay on Railway; graph storage moves to AWS.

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

## Migrate from Railway PROD

Railway GraphDB is private (`*.railway.internal`). Enable **TCP proxy** on the GraphDB service in Railway dashboard, then:

```bash
cd ../../..  # collabute-gateway root
SOURCE_URI=bolt://<railway-tcp-proxy-host>:<port> \
SOURCE_USER=gateway \
SOURCE_PASSWORD='<railway-prod-password>' \
TARGET_URI=bolt://<aws-prod-eip>:7687 \
TARGET_USER=gateway \
TARGET_PASSWORD="$(aws ssm get-parameter --name /collabute/memgraph/prod/password --with-decryption --query Parameter.Value --output text)" \
bun run infra/aws/memgraph/migrate-graph.ts
```

Compare node counts before cutover. Gateway re-runs `initializeSchema()` on connect.

## Railway cutover (DEV first)

From `.state.json` → `railwayCutover.dev`, set on **collabute-gateway** DEV:

| Variable | Value |
|----------|-------|
| `GRAPH_DB_PROVIDER` | `memgraph` |
| `GRAPH_DB_URI` | `bolt://<dev-eip>:7687` |
| `GRAPH_DB_USERNAME` | `gateway` |
| `GRAPH_DB_PASSWORD` | from SSM or `.state.json` |

Redeploy gateway. Repeat for PROD after migration verified.

## Notes

- Bootstrap sets `chown 101:101 /data/memgraph` before Docker start — without this, bind-mounted EBS causes Memgraph crash loops.
- Do **not** use Railway volumes at `/var/lib/memgraph` (vm.max_map_count limit).
- Restrict security group 7687 to Railway egress IPs when stable (currently open for setup).
- S3 backup cron: future work via `collabute-cron`.
