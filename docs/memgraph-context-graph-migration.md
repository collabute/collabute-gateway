# Memgraph Context Graph Migration

Collabute now supports a provider-neutral context graph connection. New deployments should use self-hosted Memgraph Community through the canonical `GRAPH_DB_*` variables. Legacy `NEO4J_*` variables still work for one-release rollback compatibility.

## Recommended Hosting

Use a private Railway service in the same environment as the gateway.

```env
GRAPH_DB_PROVIDER=memgraph
GRAPH_DB_URI=bolt://memgraph.railway.internal:7687
GRAPH_DB_USERNAME=
GRAPH_DB_PASSWORD=
```

Railway setup:

1. Create a service from image `memgraph/memgraph-mage:3.9.0`.
2. Mount a persistent volume at `/var/lib/memgraph`.
3. Do not expose a public domain.
4. Use Railway private networking from gateway to Memgraph on Bolt port `7687`.

Fallback hosting is a small VPS such as Hetzner or DigitalOcean running Docker, but only with private networking, VPN, or a locked-down tunnel. Do not expose Bolt publicly.

## Local Development

Run the local stack with Memgraph included:

```bash
bun run local
```

The compose stack starts `memgraph/memgraph-mage:3.9.0`, exposes Bolt on `localhost:7687`, and configures gateway with `GRAPH_DB_PROVIDER=memgraph` plus `GRAPH_DB_URI=bolt://memgraph:7687`.

## Migration From Neo4j Aura

Start gateway once against Memgraph first so schema initialization creates constraints and indexes. Then run:

```bash
LEGACY_NEO4J_URI=neo4j+s://xxx.databases.neo4j.io \
LEGACY_NEO4J_USERNAME=neo4j \
LEGACY_NEO4J_PASSWORD=... \
GRAPH_DB_URI=bolt://memgraph.railway.internal:7687 \
bun run migrate:graph:memgraph
```

The migration script copies nodes, labels, properties, relationships, embeddings, memory weights, tiers, expiry timestamps, and org/user links. It validates label and relationship counts before removing temporary migration markers.

## Cutover Checklist

1. Take a Neo4j Aura snapshot/export.
2. Start the private Memgraph service and confirm gateway logs show `Context graph connected successfully (memgraph)`.
3. Run the migration into staging and test memory health, search, feedback search, meeting connections, and `/internal/context/memory`.
4. Run the production migration.
5. Switch production gateway to `GRAPH_DB_PROVIDER=memgraph` and `GRAPH_DB_URI=bolt://memgraph.railway.internal:7687`.
6. Keep `NEO4J_*` values available until the rollback window closes.

## Backups

Run `CREATE SNAPSHOT` from a Memgraph client and copy `/var/lib/memgraph/snapshots` to external storage. Keep Railway volume backups enabled.
