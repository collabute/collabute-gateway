# Task Integration Architecture

This document describes the bi-directional task integration system that connects Collabute with external task management providers (Linear, Jira, etc.) and provides AI-powered task suggestions.

## Overview

The task integration system consists of three main components:

1. **Schema (Gateway)** - Database tables for provider connections, cached tasks, and suggestions
2. **Provider Abstraction (Task Service)** - Multi-provider interface for task operations
3. **AI Suggestions (Task Service)** - Meeting-to-task intelligence engine

```
┌─────────────────────────────────────────────────────────────────┐
│                       Collabute Gateway                         │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │                    Database Schema                       │   │
│  │  ┌─────────────┐ ┌─────────────┐ ┌─────────────────┐   │   │
│  │  │  Provider   │ │  External   │ │ Task Suggestions│   │   │
│  │  │ Connections │ │    Tasks    │ │   & Audit Log   │   │   │
│  │  └─────────────┘ └─────────────┘ └─────────────────┘   │   │
│  └─────────────────────────────────────────────────────────┘   │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                    Task Management Service                       │
│  ┌──────────────┐  ┌──────────────┐  ┌──────────────────────┐  │
│  │   Providers  │  │External Tasks│  │     Suggestions      │  │
│  │   - Linear   │  │  - Sync      │  │  - AI Generator      │  │
│  │   - (Jira)   │  │  - Cache     │  │  - Executor          │  │
│  │   - (Asana)  │  │  - CRUD      │  │  - Approval Flow     │  │
│  └──────────────┘  └──────────────┘  └──────────────────────┘  │
│         │                  │                    │               │
│         └──────────────────┼────────────────────┘               │
│                            ▼                                    │
│                      ┌──────────┐                               │
│                      │ Webhooks │                               │
│                      │ (Linear) │                               │
│                      └──────────┘                               │
└─────────────────────────────────────────────────────────────────┘
                              │
                              ▼
┌─────────────────────────────────────────────────────────────────┐
│                    External Providers                            │
│        ┌──────────┐  ┌──────────┐  ┌──────────┐                │
│        │  Linear  │  │   Jira   │  │  Asana   │                │
│        └──────────┘  └──────────┘  └──────────┘                │
└─────────────────────────────────────────────────────────────────┘
```

## Database Schema

### New Tables (Gateway)

All schema is managed in the gateway and shared with other services.

#### `task_provider_connections`
Stores OAuth connections to task providers.

| Column | Type | Description |
|--------|------|-------------|
| id | text | Primary key (cuid) |
| provider_type | TaskProviderType | LINEAR, JIRA, ASANA, MONDAY |
| organization_id | text | FK to organizations |
| connected_by_user_id | text | FK to users |
| external_workspace_id | text | Provider workspace ID |
| external_workspace_name | text | Display name |
| access_token | text | Encrypted OAuth token |
| refresh_token | text | Encrypted refresh token |
| token_expires_at | timestamp | Token expiration |
| webhook_secret | text | For webhook verification |
| is_active | boolean | Connection status |
| last_synced_at | timestamp | Last successful sync |
| sync_cursor | text | For incremental sync |

#### `provider_user_mappings`
Maps Collabute users to provider users.

| Column | Type | Description |
|--------|------|-------------|
| id | text | Primary key |
| connection_id | text | FK to provider_connections |
| user_id | text | FK to users |
| external_user_id | text | Provider user ID |
| external_user_email | text | Provider user email |
| external_user_name | text | Provider user name |

#### `external_tasks`
Cached tasks from external providers.

| Column | Type | Description |
|--------|------|-------------|
| id | text | Primary key |
| connection_id | text | FK to provider_connections |
| organization_id | text | FK to organizations |
| external_id | text | Provider task ID |
| external_key | text | Human-readable key (ENG-123) |
| external_url | text | Link to provider |
| title | text | Task title |
| description | text | Task description |
| status | NormalizedTaskStatus | BACKLOG, TODO, IN_PROGRESS, etc. |
| priority | NormalizedTaskPriority | NONE, LOW, MEDIUM, HIGH, URGENT |
| assignee_user_id | text | Mapped Collabute user |
| assignee_external_id | text | Provider assignee ID |
| due_date | timestamp | Due date |
| provider_metadata | jsonb | Provider-specific data |
| external_created_at | timestamp | Created in provider |
| external_updated_at | timestamp | Updated in provider |
| last_synced_at | timestamp | Last sync time |
| sync_version | int | For conflict resolution |

#### `task_suggestions`
AI-generated task suggestions.

| Column | Type | Description |
|--------|------|-------------|
| id | text | Primary key |
| type | SuggestionType | CREATE_TASK, UPDATE_TASK, etc. |
| status | SuggestionStatus | PENDING, APPROVED, REJECTED, etc. |
| source_type | text | meeting, calendar, manual |
| source_meeting_id | text | FK to meetings |
| source_context | text | Transcript snippet |
| title | text | Suggestion summary |
| description | text | AI explanation |
| suggested_title | text | For new tasks |
| suggested_description | text | For new tasks |
| suggested_priority | NormalizedTaskPriority | Suggested priority |
| suggested_due_date | timestamp | Suggested due date |
| target_external_task_id | text | For updates |
| proposed_changes | jsonb | Field changes |
| confidence | real | AI confidence 0.0-1.0 |
| provider_type | TaskProviderType | Target provider |
| connection_id | text | Target connection |
| target_project_id | text | Linear team / Jira project |
| reviewed_at | timestamp | When reviewed |
| reviewed_by_user_id | text | Who reviewed |
| rejection_reason | text | If rejected |
| executed_at | timestamp | When executed |
| execution_result | jsonb | Result data |
| expires_at | timestamp | Auto-expire time |
| organization_id | text | FK to organizations |
| created_for_user_id | text | Suggestion recipient |

### Enums

```typescript
TaskProviderType: LINEAR | JIRA | ASANA | MONDAY

NormalizedTaskStatus: BACKLOG | TODO | IN_PROGRESS | IN_REVIEW | DONE | CANCELLED

NormalizedTaskPriority: NONE | LOW | MEDIUM | HIGH | URGENT

SuggestionType: CREATE_TASK | UPDATE_TASK | CHANGE_STATUS | CHANGE_PRIORITY |
                UPDATE_DUE_DATE | ASSIGN_TASK | ADD_COMMENT | LINK_TASKS

SuggestionStatus: PENDING | APPROVED | REJECTED | EXPIRED | EXECUTED | FAILED
```

## Environment Variables

### Gateway
No new environment variables required for schema.

### Task Service
```bash
# Vercel AI Gateway (same as meeting-service)
AI_GATEWAY_API_KEY=your-vercel-ai-gateway-key
# Text generation is pinned to anthropic/claude-haiku-5.5

# Linear (existing)
LINEAR_CLIENT_ID=your-linear-client-id
LINEAR_CLIENT_SECRET=your-linear-client-secret
LINEAR_WEBHOOK_SECRET=your-webhook-signing-secret
```

## API Endpoints (Task Service)

### External Tasks

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/external-tasks` | List cached tasks |
| GET | `/api/external-tasks/:id` | Get single task |
| POST | `/api/external-tasks/sync` | Trigger manual sync |
| POST | `/api/external-tasks` | Create task in provider |
| PATCH | `/api/external-tasks/:id` | Update task in provider |

### Suggestions

| Method | Path | Description |
|--------|------|-------------|
| GET | `/api/suggestions` | List suggestions |
| GET | `/api/suggestions/pending-count` | Get pending count |
| GET | `/api/suggestions/:id` | Get suggestion details |
| POST | `/api/suggestions/generate` | Manual generation trigger |
| PATCH | `/api/suggestions/:id/modify` | AI-edit a pending suggestion |
| PATCH | `/api/suggestions/:id` | Alias for suggestion modify |
| POST | `/api/suggestions/:id/approve` | Approve and execute |
| POST | `/api/suggestions/:id/reject` | Reject suggestion |
| PATCH | `/api/suggestions/:id/transform` | Convert create-task suggestion to update-task |

### Webhooks

| Method | Path | Description |
|--------|------|-------------|
| POST | `/api/webhooks/linear` | Linear webhook receiver |

## Inngest Events

### Task Service Events

| Event | Description |
|-------|-------------|
| `task-management/linear-issue.synced` | Task synced to Linear |
| `task-management/external-webhook.received` | Webhook from provider |
| `task-management/external-task-sync.requested` | Manual sync requested |
| `task-management/suggestion-generation.requested` | Generate suggestions |

### Cross-Service Events

| Event | From | To | Description |
|-------|------|-----|-------------|
| `meeting/processing.completed` | Meeting Service | Task Service | Triggers suggestion generation |

## Data Flow

### 1. Bi-directional Sync

```
External Provider → Webhook → Task Service → External Tasks Cache
External Tasks Cache → Provider API → External Provider
```

### 2. Suggestion Generation

```
Meeting Service → meeting/processing.completed → Task Service
                                                      │
                                                      ▼
                                               AI Generator
                                                      │
                                                      ▼
                                           task_suggestions table
                                                      │
                                                      ▼
                                              User Approval
                                                      │
                                                      ▼
                                               Executor
                                                      │
                                                      ▼
                                           Provider API → Linear/Jira
```

### 3. Conflict Resolution

- `sync_version` for optimistic locking
- External source wins if updated >1 minute after our last sync
- Field-level merge for concurrent edits
- Status/priority always prefer external source

## Frontend Integration Points

### macOS Desktop App

1. **Suggestions Panel** - Show pending suggestions with approve/reject actions
2. **Task Viewer** - Display synced external tasks
3. **Connection Setup** - OAuth flow for Linear/Jira

### API Calls

```typescript
// Get pending suggestions count (for badge)
GET /api/suggestions/pending-count?organizationId=xxx&userId=xxx

// List pending suggestions
GET /api/suggestions?organizationId=xxx&status=PENDING

// AI-edit a pending suggestion
PATCH /api/suggestions/:id/modify
Body: { userId?: string, prompt: string }

// Approve suggestion
POST /api/suggestions/:id/approve
Body: { userId: string, modifications?: {...} }

// Reject suggestion
POST /api/suggestions/:id/reject
Body: { userId: string, reason?: string }
```

## Migration Notes

1. Run `pnpm run db:generate` in gateway to create new tables
2. Copy schema files to task service after migration
3. Configure `LINEAR_WEBHOOK_SECRET` for webhook verification
4. Set up Linear webhook to point to `/api/webhooks/linear`
