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
| **Graph Database** | Memgraph Community self-hosted, with Neo4j fallback during rollback window |
| **Package Manager** | pnpm (backend services); bun (desktop app) |

---

## 12. Context Graph

### Overview

The Context Graph is an enterprise knowledge graph that captures organizational context from meetings, decisions, AI interactions, and user actions. It enables intelligent context retrieval for AI agents via GraphRAG (Graph Retrieval-Augmented Generation).

### Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    Context Event Flow                            │
└─────────────────────────────────────────────────────────────────┘

  Meeting Service ──┐                         ┌── Meeting Nodes
  (meeting.completed│                         ├── Decision Nodes
   decision.extracted)── Redis Pub/Sub ──────►├── AITrace Nodes  ──► Neo4j
  (chat.completed)  │    (events)             ├── User Actions
                    │                         └── Relationships
                    │
           Gateway Consumer
           (writes to Neo4j)
```

### Graph Schema

#### Nodes

| Node Type | Properties | Purpose |
|-----------|------------|---------|
| `User` | id, email, name, embedding | Platform users |
| `Organization` | id, name, slug | Multi-tenant orgs |
| `Meeting` | id, title, summary, embedding, status, startTime, endTime | Meeting records |
| `Decision` | id, title, description, decisionType, confidence, embedding, status | Extracted decisions |
| `AITrace` | id, traceId, conversationId, model, input, output, duration | AI interaction logs |
| `TranscriptSegment` | id, text, speakerLabel, startTime, endTime | Meeting transcript chunks |

#### Relationships

```cypher
(User)-[:MEMBER_OF]->(Organization)
(User)-[:ATTENDED]->(Meeting)
(Meeting)-[:BELONGS_TO]->(Organization)
(Meeting)-[:HAS_SEGMENT]->(TranscriptSegment)
(Decision)-[:MADE_DURING]->(Meeting)
(Decision)-[:BELONGS_TO]->(Organization)
(User)-[:MADE]->(Decision)
(User)-[:AGREED_TO]->(Decision)
(AITrace)-[:BELONGS_TO]->(Organization)
(AITrace)-[:INVOKED_BY]->(User)
```

#### Indexes

```cypher
-- Unique constraints
CREATE CONSTRAINT user_id IF NOT EXISTS FOR (u:User) REQUIRE u.id IS UNIQUE;
CREATE CONSTRAINT org_id IF NOT EXISTS FOR (o:Organization) REQUIRE o.id IS UNIQUE;
CREATE CONSTRAINT meeting_id IF NOT EXISTS FOR (m:Meeting) REQUIRE m.id IS UNIQUE;
CREATE CONSTRAINT decision_id IF NOT EXISTS FOR (d:Decision) REQUIRE d.id IS UNIQUE;
CREATE CONSTRAINT trace_id IF NOT EXISTS FOR (t:AITrace) REQUIRE t.traceId IS UNIQUE;

-- Vector indexes (for similarity search)
CREATE VECTOR INDEX meeting_embedding IF NOT EXISTS
FOR (m:Meeting) ON (m.embedding)
OPTIONS {indexConfig: {`vector.dimensions`: 1536, `vector.similarity_function`: 'cosine'}};

CREATE VECTOR INDEX decision_embedding IF NOT EXISTS
FOR (d:Decision) ON (d.embedding)
OPTIONS {indexConfig: {`vector.dimensions`: 1536, `vector.similarity_function`: 'cosine'}};

-- B-tree indexes for filtering
CREATE INDEX meeting_org IF NOT EXISTS FOR (m:Meeting) ON (m.organizationId);
CREATE INDEX decision_org IF NOT EXISTS FOR (d:Decision) ON (d.organizationId);
CREATE INDEX trace_org IF NOT EXISTS FOR (t:AITrace) ON (t.organizationId);
```

### Services

#### Gateway Services

| Service | File | Purpose |
|---------|------|---------|
| `GraphDbService` | `src/context-graph/graph-db.service.ts` | Memgraph driver wrapper, connection pooling |
| `ContextPublisherService` | `src/context-graph/services/context-publisher.service.ts` | Publish events to Redis |
| `ContextGraphConsumerService` | `src/context-graph/services/context-graph-consumer.service.ts` | Subscribe to Redis, write to Memgraph |
| `GraphRAGService` | `src/context-graph/services/graph-rag.service.ts` | Hybrid vector + graph retrieval |
| `AgentContextService` | `src/context-graph/services/agent-context.service.ts` | Assemble context for AI |
| `UserActionService` | `src/context-graph/services/user-action.service.ts` | Track user actions |

#### Meeting Service Services

| Service | File | Purpose |
|---------|------|---------|
| `ContextGraphPublisherService` | `src/context-graph/context-graph-publisher.service.ts` | Emit events to Redis |
| `DecisionExtractorService` | `src/context-graph/decision-extractor.service.ts` | AI decision extraction |

### Event Types

```typescript
// Published when meeting processing completes
interface MeetingCompletedEvent {
  type: 'meeting.completed';
  data: {
    meetingId: string;
    organizationId: string;
    title: string;
    summary?: string;
    embedding?: number[];
    startTime: string;
    endTime: string;
    participantIds: string[];
    transcriptSegments?: TranscriptSegmentData[];
  };
}

// Published when AI extracts a decision from transcript
interface DecisionExtractedEvent {
  type: 'decision.extracted';
  data: {
    id: string;
    organizationId: string;
    title: string;
    description: string;
    decisionType: 'technical' | 'process' | 'resource' | 'strategic';
    confidence: number;
    embedding?: number[];
    sourceType: 'meeting' | 'slack' | 'manual';
    sourceId: string;
    madeByUserId?: string;
    agreedByUserIds?: string[];
  };
}

// Published after each AI chat interaction
interface ChatCompletedEvent {
  type: 'chat.completed';
  data: {
    traceId: string;
    conversationId: string;
    userId: string;
    organizationId: string;
    model: string;
    input: string;
    output: string;
    duration?: number;
    toolCalls: ToolCallData[];
    contextSources: ContextSourceRef[];
  };
}
```

### GraphRAG Retrieval

The `GraphRAGService` implements hybrid retrieval:

1. **Vector Search** - Find semantically similar nodes using embedding indexes
2. **Graph Traversal** - Expand context via relationships (max 2 hops)
3. **Relevance Scoring** - Weight by recency, relationship type, similarity
4. **Context Assembly** - Format for LLM consumption

```typescript
// Example: Retrieve context for a chat query
const context = await graphRAGService.retrieveContext({
  organizationId: 'org_123',
  userId: 'user_456',
  query: 'What did we decide about the API design?',
  embedding: [...], // 1536-dim vector
  limit: 10,
});

// Returns: meetings, decisions, related segments
```

### Environment Variables

```env
# Memgraph on AWS (Bolt protocol; uses neo4j-driver npm package)
GRAPH_DB_URI=bolt://100.56.133.25:7687
GRAPH_DB_USERNAME=gateway
GRAPH_DB_PASSWORD=xxx
```

### Decision Extraction

The `DecisionExtractorService` uses AI to extract decisions from meeting transcripts:

```typescript
// Decision types
type DecisionType = 'technical' | 'process' | 'resource' | 'strategic';

// Extraction prompt identifies:
// - Explicit decisions ("Let's go with option A")
// - Decision maker (who proposed)
// - Agreers (who confirmed)
// - Confidence score (0.0-1.0)
// - Supporting quote from transcript
```

### Data Flow

```
1. Meeting ends → Inngest triggers processing
2. AI extracts decisions → publishes decision.extracted events
3. Meeting processor → publishes meeting.completed event
4. Chat interaction → publishes chat.completed event
5. Gateway consumer → writes all events to Memgraph
6. GraphRAG → retrieves relevant context for future chats
```

### Graceful Degradation

All context graph services are optional:
- If `GRAPH_DB_URI` not set → context graph features disabled
- If `REDIS_URL` not set → Redis pub/sub disabled
- Chat and meetings continue to work without context graph
