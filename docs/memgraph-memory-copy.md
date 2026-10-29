# Copying Flow's memories from Memgraph to Postgres

Flow's per-user memories are moving from Memgraph (`AgentMemory` nodes) to
the `user_memories` table in Postgres. `MEMORY_STORE_BACKEND` decides which
store the gateway serves them from:

- `memgraph` is **the default in this release**. Deploying it changes nothing
  for users.
- `postgres` reads and writes through `UserMemoryService`. It also turns on
  the MCP `memory.list`, `memory.read`, `memory.write` and `memory.delete`
  tools, which are hidden and refused on `memgraph`.

`scripts/copy-memgraph-memories.ts` copies the Memgraph memories into
Postgres. A follow-up PR flips the code default to `postgres` once PROD has
run on it.

**Memgraph must not be shut down until this copy has run in PROD and `--verify`
passes.** This is precondition 2 in collabute-infra
`docs/DECOMMISSION-flow-migration.md`.

## What the script does

- It reads every `AgentMemory` node using the gateway's own Memgraph settings
  (`GRAPH_DB_URI`, `GRAPH_DB_USERNAME`, `GRAPH_DB_PASSWORD`, `GRAPH_DB_CA_CERT`).
  It writes to `DATABASE_URL`. Both are already set inside the gateway
  container.
- It inserts one `user_memories` row per node, keyed by `legacy_memgraph_id`.
  It keeps the organization, type, source, confidence, `createdAt`,
  `lastReferencedAt`, `expiresAt` and `conversationId`. Name, title and
  description are derived from the content.
- It skips:
  - users that no longer exist, including users deleted while it runs;
  - nodes with no id, user or content;
  - memories that have already expired;
  - **tombstoned memories**: copied memories that were later removed from
    Postgres.
- **It keeps each user at the 500-memory cap**, as the live store does. After
  copying a user's memories, it keeps the 500 most recently used (by
  `last_referenced_at`, then `updated_at`) and removes the rest. Removed
  copies are tombstoned, so a later run doesn't add them back. They are
  reported as `cappedOut` and as `OVER_CAP` lines.
- It does not merge near-identical memories, so `--verify` can compare ids
  one for one. The live store dedupes them later, on the next write.
- **It checks the Memgraph target before writing anything.** It compares
  the untouched copied rows already in Postgres (see *Orphans* below) with
  the Memgraph nodes. If Memgraph has no `AgentMemory` nodes at all, or more
  of those rows have lost their node than the prune limit allows, `--apply`
  stops before its first write, prints its summary JSON with a `refusal`
  and exits 1. That is far likelier a wrong or partial `GRAPH_DB_URI` than
  that many chats deleted. The rows found are reported as `standingOrphans`
  and `ORPHANED` lines; `--apply` never prunes them. If they really are
  gone, clear them with `--prune-orphans --max-prune=N`, then rerun
  `--apply`. (`--apply --max-prune=N` only lets the copy run past them;
  they stay.)
- **It prunes the rows it inserted that lost their node during the run.**
  When a chat is deleted while the copy runs, the copy reads the node,
  forget-conversation deletes it (no Postgres row yet, so no tombstone), then
  the copy inserts it. So after copying, `--apply` reads Memgraph again and
  deletes, with a `forgotten` tombstone, the rows *this run* inserted whose
  node is gone. That run is the only window the race needs. It lists
  Postgres before reading Memgraph, so anything deleted later is caught by
  forget-conversation itself. Pruned rows are reported as `orphansPruned`
  and `PRUNED` lines; ones it found but kept (refused, or changed before
  the delete) as `ORPHANED` lines. The same limit applies; if it trips
  here, the copy stays, the prune is skipped, and the run exits 1 with a
  `refusal`. Clear those with `--prune-orphans --max-prune=N`.

### Orphans and the prune limit

An orphan is a copied row whose Memgraph node no longer exists **and that
nothing has changed since the copy**: `updated_at = created_at` (the copy
writes both from the node's `createdAt`; every update bumps `updated_at`),
whatever its `source`: chat extraction can label a memory `user_explicit`,
and forget-conversation deletes its node like any other. A node
disappearing doesn't by itself mean the memory should go:

- forget-conversation deletes the nodes of a deleted chat (and the Postgres
  rows too, on either backend);
- the daily expiry cron (`MemoryLifecycleService.cleanupExpiredNodes`)
  deletes expired nodes;
- copied rows legitimately change in Postgres: `memory.write` to an
  existing name or the same content, or Flow re-learning the memory in a
  newer chat. A changed row is the user's memory now, whatever happens to
  its node.

The prune rechecks the rule when it deletes, so a row edited between the
listing and the delete survives. `--prune-orphans` prints the rows it
deleted as `PRUNED` lines and any it found but kept (a refusal, or an edit
in between) as `ORPHANED` lines.

A prune refuses (prints why, deletes nothing, exits 1) when Memgraph has no
`AgentMemory` nodes, or when the orphans exceed **max(50, 2% of the copied
rows checked)**. If you've checked that they really are gone, rerun
`--prune-orphans --max-prune=N`; it allows the prune when the count is at
most N.

### Tombstones: why re-runs are safe

Whenever a copied row (one with a `legacy_memgraph_id`) is removed from
`user_memories`, its Memgraph id goes into `user_memory_legacy_tombstones`
(`legacy_memgraph_id`, `user_id`, `reason`, `deleted_at`) in the same
transaction. A row can be removed in four ways:

| Reason | Cause |
| --- | --- |
| `deleted` | MCP `memory.delete` |
| `forgotten` | Forget-conversation, when the user deletes a chat, or the copy's orphan prune |
| `evicted` | The 500-per-user cap, live or during the copy |
| `expired` | The row's `expires_at` passed |

The copy never inserts a tombstoned id. So you can re-run it at any time,
including after the switch to `postgres`, and it only adds memories that
are in Memgraph and were never copied. Tombstones are deleted with their
user.

Forget-conversation deletes the chat's memories from Postgres and from
Memgraph on either backend. When Memgraph is configured and its delete fails
or takes longer than 15 s, the endpoint answers 503. Meeting-service then
keeps the chat and can retry. Both deletes are idempotent.

## Modes

| Command | Effect |
| --- | --- |
| `pnpm exec tsx scripts/copy-memgraph-memories.ts` | **Dry run (the default).** Reads both stores and prints what a copy would do, including `OVER_CAP` users and how many memories each would lose, the orphans already in Postgres (`ORPHANED`), and the `refusal` if `--apply` would stop. Writes nothing. |
| `… --apply --confirm=<postgres host> --confirm-memgraph=<memgraph host>` | Checks the Memgraph target, copies everything not yet copied or tombstoned, enforces the cap, then prunes the rows it inserted whose node is gone by the end. |
| `… --verify` | Compares id sets per user. Prints `MISSING` and `ORPHANED` lines and exits 1 if there are any. |
| `… --prune-orphans --confirm=<postgres host> --confirm-memgraph=<memgraph host>` | Only prunes orphans (untouched copied rows whose node is gone). |

Every run first prints its target: the mode, `NODE_ENV`, the Postgres host
port and database, and the Memgraph host. It never prints passwords. The
Postgres target is resolved the way node-postgres resolves it: the
`DATABASE_URL` (including `?host=`), then `PGHOST`, `PGPORT` and
`PGDATABASE`, then localhost. `--apply` and `--prune-orphans` refuse to
write to a Postgres host other than localhost (or a local socket) unless
`--confirm=<host>` names that host, as printed by the header (case doesn't
matter). What they write depends on what Memgraph holds, so they also
refuse a Memgraph host other than localhost unless `--confirm-memgraph=<host>`
names it, as printed by the `Memgraph: host=…` line (case doesn't matter).
Without these, or when a host doesn't match, they exit 2 before connecting.
So: dry-run first, read the `Postgres: host=…` and `Memgraph: host=…` lines,
then pass those hosts to `--confirm` and `--confirm-memgraph`.

`--max-prune=N` lets a prune remove up to N orphans when that is more than
the limit (see *Orphans and the prune limit*).

`--batch-size=N` sets how many nodes are read per Memgraph query (default 500).

### What `--verify` checks

- **MISSING**: every Memgraph node the copy should have made must have a row
  in Postgres or a tombstone. These nodes are valid, unexpired and belong to
  an existing user. Memories the cap removed are tombstoned, so they count as
  accounted for. Any node left over is missing. Usually it was added to
  Memgraph after the last `--apply`. Run `--apply` again.
- **ORPHANED**: every active copied row in Postgres that is untouched since
  the copy must still have its Memgraph node. This also catches users who
  have copied rows in Postgres but no Memgraph nodes at all. Rows changed in
  Postgres since the copy, or saved by the user explicitly, don't count (see
  *Orphans and the prune limit*). An orphan is usually a memory from a chat
  deleted while a copy ran. Prune it with `--prune-orphans`, then `--verify`
  again.

Both lists must be empty. The JSON summary also reports `present` (copied
rows still in Postgres) and `tombstoned` (removed since the copy).

In a checkout, the script loads the TypeScript in `src/`. The gateway image has
only `dist/`, so inside the container it loads the compiled build.

## Rollout order

1. **Deploy the gateway release that contains this change.** Its migration
   creates `user_memories` and `user_memory_legacy_tombstones` when the
   container starts. The default `MEMORY_STORE_BACKEND` is still `memgraph`,
   so users see no change.
2. **Copy and verify while Memgraph still serves:**
   1. Dry run. Check the counts and the `OVER_CAP` users, and note the
      `Postgres: host=…` and `Memgraph: host=…` lines. If the dry run
      prints a `refusal`, find out why before going on.
   2. `--apply --confirm=<postgres host> --confirm-memgraph=<memgraph host>`.
   3. `--verify`. If anything is `MISSING`, run `--apply` again, then
      `--verify` again, until it exits 0. Prune any `ORPHANED` with
      `--prune-orphans` (same confirmations) before moving on.
3. **Switch to Postgres.** Set `MEMORY_STORE_BACKEND=postgres` for the
   gateway in SSM:
   - DEV: `/collabute/dev/gateway/MEMORY_STORE_BACKEND`
   - PROD: `/collabute/prod/gateway/MEMORY_STORE_BACKEND`

   collabute-infra `scripts/ssm-secret.sh` writes these. Then redeploy the
   gateway.
4. **Delta copy.** Run `--apply` again (same confirmations), then `--verify`. This
   picks up memories saved in Memgraph between step 2 and the switch.
   Tombstones keep anything deleted, forgotten or evicted in Postgres from
   coming back.
5. **Smoke test recall.** In Flow, ask about something the user told Flow
   before the switch, such as a known preference. Check that it's recalled.
   Also check that the internal `/internal/context/memory` response has a
   `memoryIndex`, which only Postgres sets.
6. Record the counts from steps 2 and 4 in the release PR or the
   decommission checklist.

A follow-up PR flips the code default to `postgres`.

## DEV (docker compose host)

The DEV gateway runs as the `collabute-gateway-1` container on the DEV host.
Reach the host through SSM Session Manager (needs the `aws` CLI and
`session-manager-plugin`):

```bash
host=$(aws ssm get-parameter --name /collabute/dev/_host/instance-id --query Parameter.Value --output text)
aws ssm start-session --target "$host"

# on the host
run() { sudo docker exec -it collabute-gateway-1 sh -lc "cd /app && pnpm exec tsx scripts/copy-memgraph-memories.ts $*"; }
run                                  # dry run; note "Postgres: host=…" and "Memgraph: host=…"
run --apply --confirm=<postgres host> --confirm-memgraph=<memgraph host>
run --verify
run --prune-orphans --confirm=<postgres host> --confirm-memgraph=<memgraph host>   # only if --verify lists ORPHANED
```

## PROD (ECS Fargate)

Use ECS Exec into a running gateway task (container `app`). This is the same
access `pnpm run graph --ecs` uses:

```bash
task=$(aws ecs list-tasks --cluster collabute-prod --service-name gateway --desired-status RUNNING --query 'taskArns[0]' --output text)
run() {
  aws ecs execute-command --cluster collabute-prod --task "$task" --container app --interactive \
    --command "sh -lc 'cd /app && pnpm exec tsx scripts/copy-memgraph-memories.ts $*'"
}
run                                  # dry run; note "Postgres: host=…" and "Memgraph: host=…"
run --apply --confirm=<postgres host> --confirm-memgraph=<memgraph host>
run --verify
run --prune-orphans --confirm=<postgres host> --confirm-memgraph=<memgraph host>   # only if --verify lists ORPHANED
```

Run it from one task only. Writes for one user hold a per-user advisory lock,
so a second copy running at the same time can't create duplicates. It would
just count the other run's rows as already present.

## Rolling back

Set `MEMORY_STORE_BACKEND=memgraph` for the gateway (or remove the parameter
while `memgraph` is still the default) and redeploy. The internal memory
endpoints switch back to the Memgraph `AgentMemory` nodes, and the MCP
`memory.*` tools are hidden again. Memories saved in Postgres while it was the
backend are not written back to Memgraph. Forget-conversation keeps deleting
from both stores.

## Background reads

`POST /internal/context/memory` accepts `purpose: "background"` for reads no
one is waiting on, such as meeting-prep facts and briefings. On Postgres,
these return memories without marking them used, so background jobs don't
keep stale memories from being evicted. The default is `interactive`.
Meeting-service's `meeting-prep-facts` `qa` call should send it. That is a
follow-up in meeting-service.
