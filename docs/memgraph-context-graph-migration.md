# Memgraph Context Graph

Collabute uses self-hosted Memgraph Community for the context graph. Configure the gateway with `GRAPH_DB_*` variables.

## Required Variables

```env
GRAPH_DB_URI=bolt://memgraph.railway.internal:7687
GRAPH_DB_USERNAME=
GRAPH_DB_PASSWORD=
```

## Railway Setup

1. Create a service from image `memgraph/memgraph-mage:3.9.0`.
2. Mount a persistent volume at `/var/lib/memgraph`.
3. Use Railway private networking from gateway to Memgraph on Bolt port `7687`.

## Local Development

Run the local stack with Memgraph included:

```bash
bun run local
```

The compose stack starts `memgraph/memgraph-mage:3.9.0`, exposes Bolt on `localhost:7687`, and configures gateway with `GRAPH_DB_URI=bolt://memgraph:7687`.

For host-machine `bun run dev`, the gateway defaults to `bolt://localhost:7687` when `GRAPH_DB_URI` is unset.

## Backups

Run `CREATE SNAPSHOT` from a Memgraph client and copy `/var/lib/memgraph/snapshots` to external storage.
