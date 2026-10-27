# Collabute Gateway

## Code search: Graphify

Every agent (Claude Code, Codex, Cursor, and any subagent they start) uses Graphify before Read, Grep, or Glob.

1. Ask the Graphify Cloud MCP server first (`graphify`, `https://api.graphify.com/mcp`). It indexes desktop, gateway, and task, so one query covers this repo and the other two.
2. Use the local graph only when the Cloud index can't see what you need: uncommitted edits, or the MCP server is down. Run `graphify query "<question>"`, `graphify path "A" "B"`, `graphify explain "X"`, or `graphify affected "X"` against `graphify-out/graph.json`.
3. Use the graph for architecture, callers, dependencies, and how far a change reaches. Cite the file and line it returns, then open only the lines you are about to change.
4. Put these rules in the prompt of any subagent that explores code.

Git hooks rebuild `graphify-out/` on every commit and checkout (`graphify hook install`). The folder is git-ignored. Run `graphify update .` only when you're relying on the local graph for uncommitted work.

## Project Overview

This is the API Gateway for the Collabute platform - a meeting recording and transcription service. The gateway handles authentication, session management, and proxies requests to backend microservices.

## Microservice Architecture

All services are located in `/Users/behroozshahabedin/Documents/builds/`:

| Service                   | Directory                           | Description                                              |
| ------------------------- | ----------------------------------- | -------------------------------------------------------- |
| **API Gateway**           | `collabute-gateway`                 | Auth, session management, request routing (THIS SERVICE) |
| **Meeting Service**       | `collabute-meeting-service`         | Meetings, audio, transcription, calendar                 |
| **Task Service**          | `collabute-task-management-service` | Task management, Linear integration                      |
| **Communication Service** | `collabute-communication-service`   | Notifications, Slack integration                         |
| **Desktop App**           | `collabute-desktop`                 | macOS Electron app for recording                         |

## Database Schema Management

**IMPORTANT: This service (gateway) is the single source of truth for database schema.**

All Collabute services (meeting, task, communication, desktop) share one PostgreSQL database. Only this repo creates and applies migration SQL.

### Production / staging / DEV — migrations are automatic

Migrations run automatically every time a gateway container starts (PROD on ECS Fargate, DEV on the docker compose host) — no manual step. The container's start command is [`scripts/start.sh`](scripts/start.sh):

```sh
node --import tsx scripts/migrate.ts   # apply pending migrations
exec node dist/main.js                 # then start serving
```

[`scripts/migrate.ts`](scripts/migrate.ts):

1. Acquires a Postgres advisory lock (safe with multiple instances)
2. Runs preflight checks ([`scripts/check-migrations-against-db.ts`](scripts/check-migrations-against-db.ts))
3. Applies pending files in `./drizzle` via Drizzle migrator
4. Runs postflight checks that new migrations were recorded

**Agents must NOT:**

- Tell users to run `pnpm run migrate:prod`, `migrate:dev`, or raw SQL on DEV/PROD databases as a normal deploy/merge step
- Put "run migrations manually before merge" in PR checklists, ship plans, or agent todos
- Suggest shell access + SQL unless **debugging a failed startup migration** with the user
- **Edit migration SQL after it has been applied** to any environment (DEV, staging, or PROD)

If a deploy fails because the migration failed (the container exits before serving and the deploy rolls back), inspect the `scripts/migrate.ts` output in the gateway logs:

- PROD: CloudWatch log group `/collabute/prod/gateway` (e.g. `aws logs tail /collabute/prod/gateway --since 30m`)
- DEV: `docker logs collabute-gateway-1` on the DEV host (SSM Session Manager)

### Immutable migration files

**Never edit files under `drizzle/` after they have been applied** to an environment. `scripts/check-migrations-against-db.ts` compares each migration file's SHA256 hash to `public.__drizzle_migrations`; changing applied SQL causes **preflight hash drift** and blocks gateway deploys.

If the schema needs to change after a migration shipped:

1. Edit `src/database/schema/` only
2. Run `pnpm run db:generate` to create a **new forward migration** (e.g. `0050_...`)
3. Commit the new SQL + journal entry — do not rewrite `0046_...`, squash into an existing file, or post-process an already-applied migration in place

Exception: editing a migration is only acceptable if it has **never** been applied anywhere (local only, not yet merged/deployed). When in doubt, add a forward migration.

### Rules

1. **All schema changes happen here** — Edit files in `src/database/schema/`
2. **Generate versioned migrations** — `pnpm run db:generate` (includes idempotent SQL post-process)
3. **Other services copy schema only** — They maintain schema files for types/ORM but **NEVER** run migrations
4. **Shared database** — All services connect to the same PostgreSQL (`collabute`)

### Adding or changing tables (agent workflow)

1. Edit schema in `src/database/schema/` and export from `index.ts`
2. Run `pnpm run db:generate` — commit new SQL under `drizzle/` and journal updates
3. Copy changed schema files to services that need them (task-service, meeting-service, etc.)
4. **Deploy gateway** — the new container applies migrations automatically on start
5. Deploy other services that depend on new columns (after gateway deploy succeeds)

### Local development only

| Command | Use |
|---------|-----|
| `pnpm run db:generate` | Generate migration SQL from schema diff |
| `pnpm exec drizzle-kit push` | Fast local schema sync — **not** production path |
| `pnpm exec drizzle-kit studio` | Inspect DB |
| `docker compose -f docker-compose.local.yml up` | Local stack; `db-migrate` runs `scripts/migrate.ts` |

Optional debugging (not a deploy step): [`scripts/debug/migration-state-queries.sql`](scripts/debug/migration-state-queries.sql)

### Schema Files

```
src/database/schema/
├── index.ts          # Re-exports all schemas
├── enums.ts          # All PostgreSQL enums
├── utils.ts          # createId helper (cuid2)
├── auth.ts           # user, session, organization, member, invitation
├── audio.ts          # audioChunks
├── calendar.ts       # calendarEvents, calendarSyncState
├── google.ts         # googleIdentities
├── linear.ts         # linearIdentities
├── meetings.ts       # meetings, meetingParticipants
├── notifications.ts  # taskNotifications
├── slack.ts          # slackIdentities
├── tasks.ts          # tasks
└── transcriptions.ts # transcriptions
```

## Tech Stack

- **Framework**: NestJS
- **Database**: PostgreSQL with Drizzle ORM
- **Auth**: WorkOS
- **Package Manager**: pnpm
- **Runtime**: Node.js 22

## Common Commands

```bash
pnpm install            # Install dependencies
pnpm run start:dev      # Start development server
pnpm run build          # Build for production
pnpm run db:generate    # Generate migration SQL from schema changes
pnpm exec drizzle-kit studio # Open Drizzle Studio
```

## Testing

**Agents must NOT run Jest locally — not the full suite, not a single file, not in watch mode.** That means no `pnpm test`, `pnpm test:*`, `npx jest`, or `pnpm exec jest`. Jest starts one worker per CPU core at about 1.4 GB each and exhausts the machine's memory.

To check a change locally, use `pnpm typecheck`, `pnpm lint`, and `pnpm build`, then read the CI results on the PR. Gateway CI currently runs `pnpm run typecheck` only, not Jest.
