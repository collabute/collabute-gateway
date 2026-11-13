# Collabute Platform Architecture

> AI-powered meeting intelligence platform for recording, transcription, task extraction, and team collaboration.

## Architecture Overview

```
┌──────────────────────────────────────────────────────────────────┐
│                     Collabute Desktop (Electron)                  │
│    macOS app for recording meetings, UI, and real-time chat      │
└───────────────────────────┬──────────────────────────────────────┘
                            │ HTTP/WebSocket (collabute://)
                            ▼
┌──────────────────────────────────────────────────────────────────┐
│              Collabute Gateway (Port 8080)                        │
│   Auth (WorkOS), Session, Request Routing, JIT Provisioning      │
└─────────┬────────────────┬────────────────────┬──────────────────┘
          │                │                    │
          ▼                ▼                    ▼
┌─────────────────┐ ┌─────────────────┐ ┌─────────────────────────┐
│ Meeting Service │ │  Task Service   │ │ Communication Service   │
│   (Port 3001)   │ │  (Port 3004)    │ │     (Port 3003)         │
│                 │ │                 │ │                         │
│ • Meetings      │ │ • Suggestions   │ │ • Slack integration     │
│ • Transcription │ │ • Linear integ. │ │ • Notifications         │
│ • Audio/Chat    │ │ • External tasks│ │ • AI Slack agent        │
│ • Calendar sync │ │ • AI extraction │ │                         │
│ • WebSocket     │ │ • Webhooks      │ │                         │
└─────────────────┘ └─────────────────┘ └─────────────────────────┘
          │                │                    │
          └────────────────┴────────────────────┘
                            │
                            ▼
┌──────────────────────────────────────────────────────────────────┐
│                 PostgreSQL (Shared Database)                      │
│       Schema managed exclusively by collabute-gateway             │
└──────────────────────────────────────────────────────────────────┘
```

---

## Services Directory

| Service | Directory | Port | Description |
|---------|-----------|------|-------------|
| **API Gateway** | `collabute-gateway` | 8080 | Auth, session management, request routing |
| **Meeting Service** | `collabute-meeting-service` | 3001 | Meetings, audio, transcription, calendar |
| **Task Service** | `collabute-task-management-service` | 3004 | Task management, Linear integration |
| **Communication Service** | `collabute-communication-service` | 3003 | Notifications, Slack integration |
| **Desktop App** | `collabute-desktop` | - | macOS Electron app for recording |

---

## 1. Collabute Gateway

### Overview

The API Gateway is the single entry point for all client requests. It handles authentication, session management, and proxies requests to backend microservices.

### Tech Stack

- **Framework:** NestJS
- **Database:** PostgreSQL with Drizzle ORM
- **Auth:** WorkOS (SSO, OAuth)
- **Cache:** Redis
- **Package Manager:** pnpm

### Key Responsibilities

1. **Authentication** via WorkOS (SSO, OAuth)
2. **JIT Provisioning** - auto-creates users/orgs in DB when first authenticating
3. **Request Routing** - proxies to meeting/task/communication services
4. **Session Management** - cookie + bearer token validation
5. **Database Schema Owner** - all migrations run here

### Project Structure

```
src/
├── config/           # Environment configuration with Zod validation
├── database/         # PostgreSQL + Drizzle ORM connection & schema
├── session/          # Authentication & session management
│   ├── services/     # Extraction, validation, enrichment, JIT provisioning
│   └── interfaces/   # ISessionValidator, ISessionEnricher contracts
├── routing/          # Multi-service routing logic
│   ├── config/       # routes.json (service mappings)
│   └── services/     # StaticRouteRegistryService
├── proxy/            # HTTP & WebSocket request forwarding
│   ├── services/     # HttpProxyService, WebSocketProxyService
│   └── interfaces/   # IBackendProxy contract
├── common/           # Global guards, filters, interceptors
│   ├── guards/       # AuthGuard (session validation)
│   ├── filters/      # Error handling
│   └── interceptors/ # CORS, Logging
├── gateway/          # Main gateway controller
├── health/           # Health check endpoints
└── main.ts           # Bootstrap configuration
```

### Modules

| Module | Purpose |
|--------|---------|
| `ConfigModule` | Environment config + Zod validation |
| `DatabaseModule` | Drizzle ORM connection |
| `SessionModule` | Token extraction, validation, enrichment |
| `RoutingModule` | Route registry, service mapping |
| `ProxyModule` | HTTP/WebSocket forwarding |

### Authentication Flow

#### Web Flow
```
1. Frontend calls POST /api/auth/login
2. Gateway redirects to WorkOS: https://api.workos.com/user_management/authorize
3. User authenticates via WorkOS
4. WorkOS redirects back to /api/auth/callback with authorization code
5. Gateway exchanges code for access token + user info
6. Token stored as cookie (wos-session) or returned to client
7. Future requests include token in cookie or Bearer header
```

#### Desktop Flow (Electron)
```
1. Desktop calls /api/auth/desktop/login
2. Gateway generates authkit URL with optional organization_id
3. Redirect to WorkOS (opens in browser)
4. After auth, redirects to /api/auth/desktop/callback
5. Gateway returns deeplink: collabute://auth/callback?token=...&user=...
6. Electron app captures and stores token
```

### Request Processing Flow

```
Incoming Request
    ↓
LoggingInterceptor (track timing, log headers)
    ↓
CorsInterceptor (set CORS headers)
    ↓
AuthGuard
    ├→ Check if public route
    ├→ Extract session token (cookie or Bearer)
    ├→ Validate token (WorkOS API or decrypt)
    ├→ Enrich user (load from DB, handle JIT provisioning)
    └→ Attach to request.user
    ↓
GatewayController (@All() wildcard route)
    ↓
HttpProxyService or WebSocketProxyService
    ├→ Look up route in registry
    ├→ Forward to backend service
    └→ Inject user context headers
    ↓
Response
```

### API Endpoints

#### Authentication
```
GET  /api/auth/session              # Get current session
GET  /api/auth/session/refresh      # Refresh session
GET  /api/auth/desktop/login        # Desktop auth initiation
GET  /api/auth/desktop/callback     # Desktop auth callback
GET  /api/auth/login                # Web auth initiation
GET  /api/auth/callback             # Web auth callback
GET  /api/auth/logout               # Logout
POST /api/auth/token/refresh        # Refresh access token
```

#### Public Integration Callbacks
```
GET  /api/integrations/google-calendar/connect   # Google OAuth start
GET  /api/integrations/google-calendar/callback  # Google OAuth callback
GET  /api/slack/oauth/callback                   # Slack OAuth callback
POST /api/slack/events                           # Slack event webhooks
POST /api/slack/commands                         # Slack slash commands
POST /api/slack/interactive                      # Slack interactive components
GET  /api/linear/oauth/callback                  # Linear OAuth callback
POST /api/webhooks/linear                        # Linear webhooks
POST /api/inngest                                # Inngest job processing
```

### Environment Variables

```env
# Core
NODE_ENV=development|production|test
PORT=8080
DATABASE_URL=postgresql://user:pass@localhost:5432/collabute

# WorkOS Authentication
WORKOS_API_KEY=sk_...
WORKOS_CLIENT_ID=client_...
WORKOS_COOKIE_PASSWORD=<32+ characters for AES-256-GCM>
WORKOS_WEBHOOK_SECRET=whsec_...

# Backend Services
MEETING_SERVICE_URL=http://localhost:3001
TASK_SERVICE_URL=http://localhost:3004
COMMUNICATION_SERVICE_URL=http://localhost:3003

# OAuth (optional)
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...

# Redis (optional)
REDIS_URL=redis://localhost:6379

# Logging
LOG_LEVEL=debug|info|warn|error|fatal
```

---

## 2. Meeting Service

### Overview

Handles all meeting-related functionality including CRUD operations, real-time transcription, audio storage, calendar integration, and AI-powered chat.

### Tech Stack

- **Framework:** NestJS
- **Transcription:** Deepgram Nova-3, Whisper (fallback)
- **AI:** Vercel AI Gateway (`anthropic/claude-haiku-5.5`)
- **Storage:** AWS S3
- **Real-time:** Socket.IO
- **Background Jobs:** Inngest

### Project Structure

```
src/
├── ai/              # AI services (summary, chat, Q&A)
├── audio/           # S3 upload/download, chunk management
├── calendar/        # Google Calendar sync
├── chat/            # AI chat about meetings
├── common/          # Shared utilities, guards
├── config/          # Environment configuration
├── database/        # Drizzle schema (copied from gateway)
├── gmail/           # Gmail integration
├── inngest/         # Background job definitions
├── meetings/        # Meeting CRUD, lifecycle
├── qa/              # Q&A from transcriptions
├── redis/           # Redis connection
├── transcript-store/# Redis transcript storage
├── transcription/   # Deepgram, Whisper services
├── websocket/       # Socket.IO for real-time
├── app.module.ts
└── main.ts
```

### Modules

| Module | Purpose |
|--------|---------|
| `MeetingsModule` | CRUD, start/end meetings, regenerate summaries |
| `TranscriptionModule` | Deepgram real-time, Whisper fallback |
| `AudioModule` | S3 upload/download, chunk management |
| `CalendarModule` | Google Calendar sync |
| `ChatModule` | AI chat about meetings |
| `QaModule` | Q&A from transcriptions |
| `WebSocketModule` | Real-time transcription streaming |
| `InngestModule` | Background job processing |
| `AiModule` | OpenAI integration |

### Data Flow

```
1. Desktop starts recording → creates meeting, streams audio
2. Audio chunks uploaded to S3, streamed to Deepgram
3. Real-time transcript stored in Redis during meeting
4. Meeting ends → triggers Inngest processing
5. Transcript persisted to DB, AI generates summary/title
6. WebSocket notifies desktop of completion
```

### Transcription Pipeline

```
Audio Stream → Deepgram Nova-3 → Redis (real-time) → PostgreSQL
                                                   ↓
                                     AI Summary (Claude Haiku 5.5)
```

### Meeting Lifecycle

```
SCHEDULED → IN_PROGRESS → PROCESSING → COMPLETED
                              ↓
                           FAILED (on error)
```

### API Endpoints

```
# Meetings
GET    /meetings              # List meetings (paginated)
POST   /meetings              # Create meeting
GET    /meetings/:id          # Get meeting detail
PATCH  /meetings/:id          # Update meeting
DELETE /meetings/:id          # Delete meeting
POST   /meetings/:id/start    # Start recording
POST   /meetings/:id/end      # End recording
POST   /meetings/:id/regenerate-summary  # Regenerate AI summary

# Transcriptions
GET    /transcriptions/:meetingId  # Get transcription

# Audio
POST   /audio/upload          # Upload audio chunk
GET    /audio/:meetingId      # Get audio URL

# Calendar
POST   /calendar/sync         # Trigger calendar sync
GET    /calendar/events       # List calendar events

# Chat
POST   /chat                  # Send chat message about meeting
```

### WebSocket Events

```typescript
// Client → Server
'join-meeting'      // Join meeting room for updates
'leave-meeting'     // Leave meeting room

// Server → Client
'transcription-update'  // Real-time transcript chunk
'meeting-status'        // Status change notification
'error'                 // Error notification
```

---

## 3. Task Service

### Overview

Extracts actionable tasks from meeting transcripts using AI, integrates with Linear for issue management, and provides task suggestions with confidence scoring.

### Tech Stack

- **Framework:** NestJS
- **AI:** Vercel AI Gateway (`anthropic/claude-haiku-5.5`)
- **Observability:** Langfuse
- **Integration:** Linear API

### Project Structure

```
src/
├── ai/              # Vercel AI SDK, Langfuse integration
├── common/          # Shared utilities, guards
├── config/          # Environment configuration
├── database/        # Drizzle schema (copied from gateway)
├── external-tasks/  # Unified task interface
├── inngest/         # Background job definitions
├── linear/          # Linear OAuth, API, sync
├── providers/       # Task provider abstraction
├── redis/           # Redis connection
├── suggestions/     # AI task extraction
├── webhooks/        # Linear webhook handling
├── app.module.ts
└── main.ts
```

### Modules

| Module | Purpose |
|--------|---------|
| `SuggestionsModule` | AI task extraction from transcripts |
| `LinearModule` | Linear OAuth, API, sync, user matching |
| `ExternalTasksModule` | Unified task interface |
| `WebhooksModule` | Linear webhook handling |
| `ProvidersModule` | Task provider abstraction |
| `AiModule` | OpenRouter/PostHog integration |

### AI Suggestion Generation

The suggestion generator uses `anthropic/claude-haiku-5.5` through Vercel AI Gateway with structured output to extract tasks from meeting transcripts.

#### Confidence Scoring

Each suggestion includes confidence factors:

| Factor | Weight | Description |
|--------|--------|-------------|
| `explicitAssignment` | 0.30 | "John, can you..." = high |
| `agreementSignals` | 0.15 | "sounds good", "let's do it" |
| `negationSignals` | -0.20 | "actually, let's not" = reduces confidence |
| `actionLanguageStrength` | 0.20 | "we need to" (0.8) vs "we might" (0.2) |
| `specificity` | 0.35 | Clear deliverable vs vague idea |

#### Post-Processing

1. **Assignee Resolution** - matches names mentioned in transcript to Linear team members
2. **Date Resolution** - parses expressions like "by Friday", "next week", "end of sprint"
3. **Duplicate Detection** - checks against existing Linear issues
4. **Label Inference** - detects task type (bug, feature), component, area

### Suggestion Types

```typescript
type SuggestionType =
  | 'CREATE_TASK'      // New task from meeting
  | 'UPDATE_TASK'      // Update existing task
  | 'CHANGE_STATUS'    // Status change
  | 'CHANGE_PRIORITY'  // Priority change
  | 'UPDATE_DUE_DATE'; // Due date change
```

### Linear Integration

- **OAuth** - workspace connection with token refresh
- **Sync** - bidirectional sync with Linear issues
- **User Matching** - map meeting participants to Linear users
- **Webhooks** - receive issue updates from Linear

### API Endpoints

```
# Suggestions
GET    /suggestions              # List suggestions
GET    /suggestions/pending-count # Get pending suggestion count
GET    /suggestions/:id          # Get suggestion detail
POST   /suggestions/generate     # Generate from meeting
PATCH  /suggestions/:id/modify   # AI-edit a pending suggestion
PATCH  /suggestions/:id          # Alias for suggestion modify
POST   /suggestions/:id/approve  # Accept and create task
POST   /suggestions/:id/reject   # Dismiss suggestion
PATCH  /suggestions/:id/transform # Convert create-task suggestion to update-task

# External Tasks
GET    /external-tasks           # List synced tasks
GET    /external-tasks/:id       # Get task detail
PATCH  /external-tasks/:id       # Update task

# Linear
GET    /linear/status            # Connection status
POST   /linear/connect           # Start OAuth
GET    /linear/callback          # OAuth callback
GET    /linear/teams             # List Linear teams
GET    /linear/projects          # List projects
POST   /linear/sync              # Trigger sync
```

---

## 4. Communication Service

### Overview

Handles all external communication including Slack integration, notifications, and AI-powered Slack bot responses.

### Tech Stack

- **Framework:** NestJS
- **Slack:** @slack/web-api
- **AI:** Vercel AI SDK

### Project Structure

```
src/
├── ai/              # AI service for Slack responses
├── common/          # Shared utilities, token encryption
├── config/          # Environment configuration
├── database/        # Drizzle schema (copied from gateway)
├── inngest/         # Background job definitions
├── notifications/   # User notification management
├── redis/           # Redis connection
├── slack/           # Slack integration
│   ├── agent/       # AI agent for Slack
│   ├── internal/    # Internal services
│   ├── suggestions/ # Slack-based suggestions
│   └── types/       # TypeScript types
├── app.module.ts
└── main.ts
```

### Modules

| Module | Purpose |
|--------|---------|
| `SlackModule` | Full Slack integration |
| `NotificationsModule` | User notification management |
| `InngestModule` | Background job processing |

### Slack Features

| Feature | Description |
|---------|-------------|
| **OAuth** | Workspace connection with token encryption |
| **Commands** | Slash command handling |
| **Events** | Message events, app mentions |
| **Interactive** | Modals, buttons, block actions |
| **AI Agent** | Conversational assistant |
| **Rate Limiting** | Token bucket per workspace |
| **Error Tracking** | Workspace health monitoring |

### SlackApiService Capabilities

```typescript
// User & Channel Management
listUsers(orgId)
listChannels(orgId)
getUserInfo(orgId, slackUserId)
getChannelInfo(orgId, channelId)

// Messaging
sendMessage(orgId, channelId, text, options)
sendDirectMessage(orgId, slackUserId, text, options)

// Modals
openModal(orgId, triggerId, view)
updateModal(orgId, viewId, view)

// Search & History
searchMessages(orgId, query, options)
getConversationMessages(orgId, channelId, limit, cursor)
getThreadReplies(orgId, channelId, threadTs, limit)

// Assistant API
setAssistantThreadStatus(orgId, channelId, threadTs, status)
setAssistantSuggestedPrompts(orgId, channelId, threadTs, prompts)
setAssistantThreadTitle(orgId, channelId, threadTs, title)
```

### Rate Limiting

- Token bucket algorithm per workspace
- Configurable burst and refill rates
- Retry-after header support
- Graceful degradation on rate limit

### API Endpoints

```
# Slack OAuth
GET  /slack/status              # Connection status
POST /slack/connect             # Start OAuth
GET  /slack/oauth/callback      # OAuth callback
POST /slack/disconnect          # Disconnect workspace

# Slack Events (webhook)
POST /slack/events              # Receive Slack events
POST /slack/commands            # Handle slash commands
POST /slack/interactive         # Handle interactive components

# Notifications
GET  /notifications             # List user notifications
POST /notifications/:id/read    # Mark as read
POST /notifications/:id/dismiss # Dismiss notification
```

---

## 5. Desktop App (Electron)

### Overview

Native macOS application for recording meetings, viewing transcripts, managing tasks, and AI-powered chat.

### Tech Stack

- **Framework:** Electron + Electron Forge
- **UI:** React 18 + TailwindCSS
- **State:** TanStack Query
- **Build:** Vite
- **Real-time:** Socket.IO Client

### Project Structure

```
src/
├── main/              # Electron main process
│   ├── constants/     # App constants
│   ├── ipc/           # IPC handlers
│   ├── services/      # Main process services
│   │   ├── auth.ts
│   │   ├── recording.ts
│   │   ├── permissions.ts
│   │   ├── storage.ts
│   │   ├── notification.service.ts
│   │   └── websocket/
│   └── tray/          # System tray
├── preload/           # IPC bridge (contextBridge)
├── renderer/          # React UI
│   ├── components/    # UI components
│   │   ├── chat/
│   │   ├── folders/
│   │   ├── layout/
│   │   ├── meetings/
│   │   ├── settings/
│   │   └── tasks/
│   ├── hooks/         # Custom React hooks
│   ├── lib/           # Utilities
│   └── constants/
└── shared/            # Shared types between main/renderer
```

### Main Process Services

| Service | Purpose |
|---------|---------|
| `AuthService` | WorkOS OAuth, token storage, refresh |
| `RecordingService` | System audio capture, streaming |
| `PermissionsService` | macOS microphone/screen permissions |
| `StorageService` | Secure local storage |
| `NotificationService` | Native macOS notifications |
| `UserNotificationClient` | WebSocket for real-time updates |

### IPC Channels

```typescript
// Authentication
'auth:login'
'auth:logout'
'auth:getUser'
'auth:isAuthenticated'

// Recording
'recording:start'
'recording:stop'
'recording:getState'
'recording:onStateChanged'

// Permissions
'permissions:check'
'permissions:request'

// Meetings
'meetings:list'
'meetings:getDetail'
'meetings:create'

// Notifications
'notifications:onClicked'
'notifications:calendarReminder'
'notifications:transcriptionComplete'
```

### Deep Links

The app registers the `collabute://` protocol for OAuth callbacks:

```
collabute://auth/callback?token=...&user=...        # WorkOS callback
collabute://auth/google/callback?code=...           # Google OAuth callback
```

### UI Views

| View | Description |
|------|-------------|
| **Home** | Recording controls, AI chat, recent meeting |
| **Meetings** | List with search, detail view with transcript |
| **Tasks** | Task suggestions, Linear sync status |
| **Settings** | Account, integrations (Google, Slack, Linear) |

### Recording Flow

```
1. User clicks "Start Recording"
2. Check microphone/screen permissions
3. Request permissions if needed
4. Start audio capture (system + microphone)
5. Create meeting via API
6. Stream audio chunks to server
7. Display real-time transcription via WebSocket
8. User clicks "Stop"
9. End recording, trigger processing
10. Show "Recent Meeting" card with status
11. Receive notification when transcript ready
```

### Security

- **Context Isolation** - renderer can't access Node.js
- **Sandbox** - renderer process sandboxed
- **Preload Scripts** - controlled API exposure
- **Token Encryption** - sensitive data encrypted at rest

---

## 6. Database Schema

### Schema Management

**Important:** The gateway service is the single source of truth for database schema.

1. All schema changes happen in `collabute-gateway/src/database/schema/`
2. All migrations run from gateway using `pnpm run db:generate` and deploy (migrations apply automatically when the gateway container starts, via `scripts/start.sh`)
3. Other services copy schema files but NEVER run migrations
4. All services connect to the same PostgreSQL database

### Schema Files

```
src/database/schema/
├── index.ts          # Re-exports all schemas
├── enums.ts          # PostgreSQL enums
├── utils.ts          # createId helper (cuid2)
├── auth.ts           # user, session, organization, member, invitation
├── audio.ts          # audioChunks
├── calendar.ts       # calendarEvents, calendarSyncState
├── google.ts         # googleIdentities
├── linear.ts         # linearIdentities, linearWorkspaces
├── meetings.ts       # meetings, meetingParticipants
├── notifications.ts  # notifications, userNotifications
├── slack.ts          # slackIdentities, slackWorkspaces
├── tasks.ts          # taskSuggestions, externalTasks, suggestionAuditLog
└── transcriptions.ts # transcriptions, transcriptionSegments, meetingSummaries
```

### Entity Relationships

```
Organization ─────┬───── User (via Member)
                  │
                  ├───── Meeting ─────┬───── Participant
                  │                   ├───── Transcription ──── Summary
                  │                   └───── AudioChunk
                  │
                  ├───── TaskSuggestion ──── ExternalTask
                  │
                  ├───── CalendarEvent
                  │
                  ├───── SlackWorkspace ──── SlackIdentity
                  │
                  └───── LinearWorkspace ──── LinearIdentity
```

---

## 7. External Integrations

| Integration | Service | Purpose | Auth Method |
|-------------|---------|---------|-------------|
| **WorkOS** | Gateway | SSO, user management | API Key |
| **Deepgram** | Meeting | Real-time transcription | API Key |
| **Vercel AI Gateway** | Gateway, Meeting, Task, Communication | Text generation and embeddings | API Key |
| **Linear** | Task | Issue sync | OAuth 2.0 |
| **Slack** | Communication | Messaging, bot | OAuth 2.0 |
| **Google Calendar** | Meeting | Event sync | OAuth 2.0 |
| **AWS S3** | Meeting | Audio storage | IAM Credentials |
| **Langfuse** | Task | AI observability | API Key |
| **Redis** | All | Caching, real-time | Connection URL |
| **Inngest** | All | Background jobs | API Key |

---

## 8. Background Processing

### Inngest Functions

All services use Inngest for reliable background job processing.

#### Meeting Service
- `meeting.process` - Process meeting after recording ends
- `transcription.cleanup` - Clean up old transcripts from Redis
- `calendar.sync` - Periodic calendar sync

#### Task Service
- `suggestions.generate` - Generate task suggestions from transcript
- `linear.sync` - Sync with Linear issues

#### Communication Service
- `notification.send` - Send notifications
- `slack.message` - Send Slack messages

---

## 9. Development

### Prerequisites

- Node.js 22.x
- pnpm (package manager)
- PostgreSQL 15+
- Redis 7+

### Local Setup

```bash
# Clone all repositories
cd ~/Documents/builds
git clone <gateway-repo> collabute-gateway
git clone <meeting-repo> collabute-meeting-service
git clone <task-repo> collabute-task-management-service
git clone <comm-repo> collabute-communication-service
git clone <desktop-repo> collabute-desktop

# Start infrastructure
cd collabute-gateway
docker-compose -f docker-compose.dev.yml up -d

# Install dependencies (each backend service)
pnpm install

# Generate and apply database migrations (gateway only)
pnpm run db:generate
pnpm run migrate:dev

# Start gateway
pnpm run start:dev
```

### Service Ports

| Service | Port |
|---------|------|
| Gateway | 8080 |
| Meeting | 3001 |
| Communication | 3003 |
| Task | 3004 |
| PostgreSQL | 5432 |
| Redis | 6379 |

### Common Commands

```bash
# Gateway
pnpm run start:dev       # Start development server
pnpm run db:generate     # Generate migration SQL from schema
pnpm run db:studio       # Open Drizzle Studio

# All backend services
pnpm run build           # Build for production
pnpm run start:prod      # Start production server
pnpm run lint            # Run oxlint
pnpm test                # Run tests

# Desktop (collabute-desktop — separate repo)
bun run dev              # Start Electron dev
bun run build:mac        # Build macOS app
```

---

## 10. Deployment

### Docker

Each service includes Dockerfile and docker-compose files:

```bash
# Production build
docker build -t collabute-gateway .

# Development with hot reload
docker-compose -f docker-compose.dev.yml up
```

### Environment-Specific Configuration

- `.env.development` - Local development
- `.env.production` - Production deployment
- `.env.test` - Test environment

### Health Checks

All services expose health endpoints:

```
GET /health    # Basic health check
GET /healthz   # Kubernetes-style probe
```

---

## 11. Security

### Authentication

- WorkOS handles all authentication (SSO, MFA)
- Sealed sessions with AES-256-GCM encryption
- JWT tokens with refresh token rotation
- Organization-scoped access control

### Data Protection

- Token encryption at rest (Slack, Linear tokens)
- Context isolation in Electron
- Sandboxed renderer process
- Raw body preservation for webhook signatures

### API Security

- Rate limiting (Throttler)
- CORS configuration
- Request validation (Zod)
- Organization-scoped data queries

---

## Appendix: Tech Stack Summary

| Layer | Technology |
|-------|------------|
| **Frontend** | React 18, TailwindCSS, TanStack Query |
| **Desktop** | Electron, Vite |
| **Backend** | NestJS, Express |
| **Database** | PostgreSQL, Drizzle ORM |
| **Cache** | Redis |
| **Auth** | WorkOS |
| **AI** | Vercel AI Gateway (`anthropic/claude-haiku-5.5`), Deepgram |
| **Storage** | AWS S3 |
| **Real-time** | Socket.IO |
| **Jobs** | Inngest |
| **Observability** | Langfuse, Pino |
| **Vector Search** | pgvector in PostgreSQL (1536-dim embeddings via OpenRouter) |
| **Package Manager** | pnpm (backend services); bun (desktop app) |

---

## 12. Context Graph

### Overview

The context graph is Flow's organizational memory: decisions, blockers, decision requests and suggestion outcomes captured from meetings, Slack and the task service, plus each user's own memories. All of it lives in PostgreSQL. Memgraph (and Neo4j before it) was removed on 2026-11-12, after its data was copied once into Postgres; the hosts are deleted, and the gateway has no graph-database client or `GRAPH_DB_*` settings.

### Architecture

```
  Gateway ───────────┐
  Task Service       ├── Redis Pub/Sub ──► ContextGraphConsumerService ──► context_* tables
  Communication Svc ─┘  (context-graph-events)

  Internal callers ──► ContextRetrievalService / MemoryInjectorService
                         ├── ContextStoreService ──► meetings, tasks, topics (their own tables)
                         │                       └─► context_decisions (pgvector similarity)
                         └── UserMemoryService ────► user_memories
```

### Tables

Org memory with no other home has its own tables (`src/database/schema/context-memory.ts`, migration `0142`): `context_decisions`, `context_blocker_signals`, `context_decision_requests`, `context_suggestion_outcomes` and `organization_contexts`, plus Documents (`hub_documents`, `hub_document_sections`) and the company brain (`company_brain_sources`, `company_brain_chunks`). Meetings, topics, tasks and participants are read from the tables that own them, and meetings are always filtered by the caller's meeting access.

Flow's per-user memories are `user_memories` (`src/database/schema/user-memories.ts`), served by `UserMemoryService` (`src/intelligence/user-memory/`).

The `legacy_memgraph_id` column and tombstone table of `user_memories` are left over from the one-off copy. Nothing reads them any more (deleting a copied memory still writes its tombstone); dropping them needs a gateway migration.

### Embeddings

Vectors are 1536-dim (`EmbeddingService`, through OpenRouter), stored in pgvector columns and compared by cosine distance (`<=>`) in SQL:

| Column | Used for |
|--------|----------|
| `context_decisions.embedding` | Decisions related to a query (`ContextStoreService.semanticDecisions`) |
| `meeting_search_chunks.embedding` | Meetings related to a query |
| `hub_document_sections.embedding` | Document search |
| `company_brain_chunks.embedding` | Company brain search |
| `user_memories.embedding` | Merging reworded memories, and ranking and searching memories by meaning |

A user memory without an embedding (written before the column existed, or whose embedding failed or timed out when it was saved) is found by keywords only until the `embed-user-memories` cron task embeds it: every 15 minutes, at most 2,000 memories and 5 minutes per run, skipped when `OPENROUTER_API_KEY` is unset. Each run logs how many it embedded, how many failed and how many remain. `scripts/backfill-user-memory-embeddings.ts` runs the same backfill by hand.

### Services

| Service | File | Purpose |
|---------|------|---------|
| `ContextPublisherService` | `src/intelligence/context-graph/services/context-publisher.service.ts` | Publish context events to Redis |
| `ContextGraphConsumerService` | `src/intelligence/context-graph/services/context-graph-consumer.service.ts` | Subscribe to `context-graph-events` and write org memory to Postgres |
| `ContextStoreService` | `src/intelligence/context-graph/services/context-store.service.ts` | Postgres reads for meetings, decisions, topics and tasks |
| `ContextRetrievalService` | `src/intelligence/context-graph/services/context-retrieval.service.ts` | Context for internal callers (meeting, task and communication services) |
| `MemoryInjectorService` | `src/intelligence/context-graph/services/memory-injector.service.ts` | Assemble memory and context for AI prompts |
| `UserMemoryService` | `src/intelligence/user-memory/user-memory.service.ts` | Flow's per-user memories |

### Event Types

The consumer stores `decision.extracted`, `blocker.signal`, `decision.requested`, `suggestion.reviewed` and `suggestion.feedback`, and `meeting.completed` refreshes the org context. Other events, such as chat traces and user actions, are ignored because nothing read them back.

### Graceful Degradation

- If `REDIS_URL` is not set, Redis pub/sub is disabled and no context events flow.
- If `OPENROUTER_API_KEY` is not set, nothing is embedded, and Flow's memories are ranked and searched by keywords alone.
- Chat and meetings keep working without either.
