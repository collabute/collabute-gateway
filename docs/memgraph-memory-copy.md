# Copying Flow's memories from Memgraph to Postgres

Flow's per-user memories have moved from Memgraph (`AgentMemory` nodes) to the
`user_memories` table in Postgres. The gateway reads and writes them through
`UserMemoryService` when `MEMORY_STORE_BACKEND=postgres`, which is the default.
Memories saved before that switch are still only in Memgraph.
`scripts/copy-memgraph-memories.ts` copies them over.

**Memgraph must not be shut down until this copy has run in PROD and `--verify`
passes.** This is precondition 2 in collabute-infra
`docs/DECOMMISSION-flow-migration.md`.

## What the script does

- It reads every `AgentMemory` node using the gateway's own Memgraph settings
  (`GRAPH_DB_URI`, `GRAPH_DB_USERNAME`, `GRAPH_DB_PASSWORD`, `GRAPH_DB_CA_CERT`).
  It writes to `DATABASE_URL`. Both are already set inside the gateway
  container.
- It inserts one `user_memories` row per node, keyed by `legacy_memgraph_id`.
  It keeps type, source, confidence, `createdAt`, `lastReferencedAt`,
  `expiresAt` and `conversationId`. Name, title and description are derived
  from the content.
- It skips:
  - users that no longer exist;
  - nodes with no id, user or content;
  - memories that have already expired.
- **It is idempotent.** Nodes copied by an earlier run count as "already present"
  and are not rewritten. Re-run it as often as you like.
- It does not merge near-identical memories, so `--verify` can compare counts
  one for one. The live store dedupes them later, on the next write.
- It prints JSON counts:
  - `read`: nodes read;
  - `usersWithMemories`;
  - `copied`;
  - `alreadyPresent`;
  - `skipped` by reason;
  - `perType`.

| Command | Effect |
| --- | --- |
| `pnpm exec tsx scripts/copy-memgraph-memories.ts --dry-run` | Reads both stores and prints what a copy would do. Writes nothing. |
| `pnpm exec tsx scripts/copy-memgraph-memories.ts` | Copies everything not copied yet. |
| `pnpm exec tsx scripts/copy-memgraph-memories.ts --verify` | Compares, per user, the memories that should have been copied (valid, unexpired, existing user) with the copied rows still active in Postgres. Prints any mismatches and exits 1 if there are any. |

`--batch-size=N` sets how many nodes are read per Memgraph query (default 500).

In a checkout, the script loads the TypeScript in `src/`. The gateway image has
only `dist/`, so inside the container it loads the compiled build.

## When to run it

1. **Deploy the gateway release that contains this change.**
   - Its migration creates `user_memories` when the container starts.
   - Once it is live, chat injections read memories from Postgres. Until the
     copy runs, Flow won't see memories saved before the switch.
   - So run the copy right after the deploy.
   - To avoid even that gap: set `MEMORY_STORE_BACKEND=memgraph` for the
     gateway, deploy, copy and verify, then remove the setting and redeploy.
     After that last deploy, run the copy again: it picks up anything saved in
     Memgraph in the meantime.
2. `--dry-run` and check the counts.
3. Run the copy.
4. `--verify`. It must exit 0.
5. Record the counts in the release PR or the decommission checklist.

On a mismatch, run the copy again and verify again. A mismatch that persists
means one of two things:

- memories were deleted in Postgres after the copy (for example, the user
  deleted a chat, or the 500-per-user cap evicted them);
- memories were added in Memgraph after the copy.

The `MISMATCH` lines show which users differ.

## DEV (docker compose host)

The DEV gateway runs as the `collabute-gateway-1` container on the DEV host.
Reach the host through SSM Session Manager (needs the `aws` CLI and
`session-manager-plugin`):

```bash
host=$(aws ssm get-parameter --name /collabute/dev/_host/instance-id --query Parameter.Value --output text)
aws ssm start-session --target "$host"

# on the host
sudo docker exec -it collabute-gateway-1 sh -lc 'cd /app && pnpm exec tsx scripts/copy-memgraph-memories.ts --dry-run'
sudo docker exec -it collabute-gateway-1 sh -lc 'cd /app && pnpm exec tsx scripts/copy-memgraph-memories.ts'
sudo docker exec -it collabute-gateway-1 sh -lc 'cd /app && pnpm exec tsx scripts/copy-memgraph-memories.ts --verify'
```

## PROD (ECS Fargate)

Use ECS Exec into a running gateway task (container `app`). This is the same
access `pnpm run graph --ecs` uses:

```bash
task=$(aws ecs list-tasks --cluster collabute-prod --service-name gateway --desired-status RUNNING --query 'taskArns[0]' --output text)

aws ecs execute-command --cluster collabute-prod --task "$task" --container app --interactive \
  --command "sh -lc 'cd /app && pnpm exec tsx scripts/copy-memgraph-memories.ts --dry-run'"
aws ecs execute-command --cluster collabute-prod --task "$task" --container app --interactive \
  --command "sh -lc 'cd /app && pnpm exec tsx scripts/copy-memgraph-memories.ts'"
aws ecs execute-command --cluster collabute-prod --task "$task" --container app --interactive \
  --command "sh -lc 'cd /app && pnpm exec tsx scripts/copy-memgraph-memories.ts --verify'"
```

Run it from one task only. Writes for one user hold a per-user advisory lock,
so a second copy running at the same time can't create duplicates. It would
just count the other run's rows as already present.

## Rolling back

Set `MEMORY_STORE_BACKEND=memgraph` for the gateway and redeploy. The internal
memory endpoints switch back to the Memgraph `AgentMemory` nodes. Memories saved
in Postgres while it was the backend are not written back to Memgraph.
