# Collabute Gateway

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

### Rules

1. **All schema changes happen here** - Edit files in `src/database/schema/`
2. **All migrations run from here** - Use `bun drizzle-kit push` or `bun drizzle-kit generate`
3. **Other services copy schema** - They maintain their own schema files but NEVER run migrations
4. **Shared database** - All services connect to the same PostgreSQL database (`collabute`)

### Adding New Tables

1. Create or edit schema file in `src/database/schema/`
2. Export from `src/database/schema/index.ts`
3. Run `bun drizzle-kit push` to apply changes
4. Copy the schema file to other services that need it (meeting-service, task-service, etc.)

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
- **Package Manager**: bun

## Common Commands

```bash
bun install          # Install dependencies
bun run dev          # Start development server
bun run build        # Build for production
bun drizzle-kit push # Push schema changes to database
bun drizzle-kit studio # Open Drizzle Studio
```
