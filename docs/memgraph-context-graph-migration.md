# Memgraph Context Graph

Collabute uses self-hosted Memgraph for the context graph. **Production and DEV graph storage run on AWS EC2**; the gateway (PROD on ECS Fargate, DEV on the docker compose host) connects over Bolt from fixed egress IPs (PROD NAT `54.204.209.71`, DEV host `54.197.191.150`).

## Required Variables (gateway)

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
./harden-security-group.sh
```

Full runbook: [infra/aws/memgraph/README.md](../infra/aws/memgraph/README.md) and [SECURITY.md](../infra/aws/memgraph/SECURITY.md).

Set the `GRAPH_DB_*` variables in the gateway and cron SSM config (`/collabute/<env>/gateway/`, `/collabute/<env>/cron/`) for DEV and PROD, then redeploy.

## Local Development

Run the local stack with Memgraph included:

```bash
pnpm run local
```

The compose stack starts `memgraph/memgraph-mage:3.9.0`, exposes Bolt on `localhost:7687`, and configures gateway with `GRAPH_DB_URI=bolt://memgraph:7687`.

For host-machine `pnpm run dev`, the gateway defaults to `bolt://localhost:7687` when `GRAPH_DB_URI` is unset.

## Visualize / query the graph

```bash
pnpm run graph --ecs --env PROD
pnpm run graph:query --ecs --env PROD 'MATCH (n) RETURN count(n)'
```

Uses ECS Exec into the PROD gateway task (needs the `aws` CLI and `session-manager-plugin`), which connects to AWS Memgraph. For DEV, open an SSM port forward to Memgraph and use `--direct` with `GRAPH_DB_URI`.

## Backups

Run `CREATE SNAPSHOT` from a Memgraph client and copy `/var/lib/memgraph/snapshots` to external storage (on AWS: EBS volume at `/data/memgraph`).
