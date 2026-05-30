# Memgraph Context Graph

Collabute uses self-hosted Memgraph for the context graph. **Production and DEV graph storage run on AWS EC2**; the gateway on Railway connects over Bolt using static outbound IPs.

## Required Variables (Railway gateway)

```env
GRAPH_DB_URI=bolt://<aws-memgraph-elastic-ip>:7687
GRAPH_DB_USERNAME=gateway
GRAPH_DB_PASSWORD=<from-ssm-or-state-file>
```

See `infra/aws/memgraph/.state.json` for DEV/PROD Elastic IPs after provisioning.

## AWS Setup

Provision and harden Memgraph on AWS:

```bash
cd infra/aws/memgraph
./deploy.sh
./fetch-railway-egress-ips.sh
./harden-security-group.sh
```

Full runbook: [infra/aws/memgraph/README.md](../infra/aws/memgraph/README.md) and [SECURITY.md](../infra/aws/memgraph/SECURITY.md).

Set the `GRAPH_DB_*` variables on **collabute-gateway** (DEV and PROD) and redeploy.

## Local Development

Run the local stack with Memgraph included:

```bash
pnpm run local
```

The compose stack starts `memgraph/memgraph-mage:3.9.0`, exposes Bolt on `localhost:7687`, and configures gateway with `GRAPH_DB_URI=bolt://memgraph:7687`.

For host-machine `pnpm run dev`, the gateway defaults to `bolt://localhost:7687` when `GRAPH_DB_URI` is unset.

## Visualize / query the graph

```bash
pnpm run graph --railway --env PROD
pnpm run graph:query --railway --env PROD 'MATCH (n) RETURN count(n)'
```

Uses Railway SSH into gateway, which connects to AWS Memgraph.

## Backups

Run `CREATE SNAPSHOT` from a Memgraph client and copy `/var/lib/memgraph/snapshots` to external storage (on AWS: EBS volume at `/data/memgraph`).
