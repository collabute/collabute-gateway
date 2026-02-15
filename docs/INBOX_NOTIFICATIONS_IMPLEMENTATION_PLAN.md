# Inbox Notifications – Implementation Plan

## Executive Summary

The inbox UI exists in the desktop app and the gateway has storage + API, but **no backend service creates inbox entries or emits real-time WebSocket events**. This plan wires the full flow across meeting-service, task-management-service, and gateway.

---

## Current State

| Component | Status | Notes |
|-----------|--------|-------|
| **Gateway** `user_notifications` table | ✅ Ready | Schema, InboxService, `POST /api/inbox/internal/create` |
| **Desktop** Inbox UI | ✅ Ready | Fetches from gateway, listens for `inbox:notification` |
| **Meeting-service** WebSocket | ⚠️ Partial | Emits `meeting:status-changed`, `meeting:share-ready`, `calendar:event-reminder` – no `inbox:notification` |
| **Task-service** | ⚠️ Partial | Has `emitUserNotificationRequested()`, `NotificationGeneratorService` – never called, no consumer |
| **Inbox creation** | ❌ Missing | No service calls gateway create endpoint |
| **WebSocket `inbox:notification`** | ❌ Missing | Meeting-service does not emit it |

---

## Target Events → Inbox

| Event | Source | Type | Trigger Point |
|-------|--------|------|---------------|
| Transcript ready | Meeting-service | `TRANSCRIPT_READY` | Meeting status PROCESSING → COMPLETED |
| Meeting share ready | Meeting-service | `MEETING_COMPLETED` | Post-meeting share content generated |
| Calendar reminder | Meeting-service | New or `SYSTEM` | 10min / 1min before event |
| Suggestions created | Task-service | `SUGGESTION_CREATED` | After `POST /suggestions/generate` |
| Task approved | Task-service | `TASK_APPROVED` | After `POST /suggestions/:id/approve` |
| Task updated (Linear) | Task-service | `TASK_UPDATED` | External webhook / sync |

---

## Architecture

```
┌─────────────────────┐     POST /api/inbox/internal/create     ┌─────────────────┐
│  Meeting-service    │ ───────────────────────────────────────▶│    Gateway      │
│  Task-service      │     (x-internal-key)                     │  user_notif...  │
└─────────┬───────────┘                                          └─────────────────┘
          │
          │ emit inbox:notification
          ▼
┌─────────────────────┐
│  WebSocket (meeting)│ ──────▶ Desktop (user:${userId} room)
└─────────────────────┘
```

**Important:** Only meeting-service has WebSocket. Task-service must either:
- Call meeting-service to emit, or
- Emit an Inngest event that meeting-service consumes and then emits via WebSocket.

---

## Implementation Plan

### Phase 1: Meeting-Service – Inbox Client + WebSocket Emit

**Goal:** Meeting-service creates inbox entries and emits `inbox:notification` for its own events.

#### 1.1 Create `InboxClient` (meeting-service)

- **Path:** `src/common/clients/inbox.client.ts`
- **Role:** HTTP client to gateway `POST /api/inbox/internal/create`
- **Config:** `API_GATEWAY_URL`, `INTERNAL_SERVICE_KEY` (already used elsewhere)
- **Method:** `createNotification(input: CreateNotificationInput): Promise<InboxNotificationResponse>`

#### 1.2 Add `emitInboxNotification` to WebSocketService

- **Path:** `src/websocket/websocket.service.ts`
- **Change:** Add `emitInboxNotification(userId: string, notification: InboxNotification): void`
- **Implementation:** Emit `inbox:notification` to `user:${userId}` room
- **Types:** Add `INBOX_NOTIFICATION: 'inbox:notification'` to `ServerEvents` in `websocket.types.ts`

#### 1.3 Wire meeting-processor workflow

- **Path:** `src/inngest/workflows/meeting-processor.workflow.ts`
- **Step 7 (notify-user-completed):** After `emitMeetingStatusChanged`:
  1. Call `InboxClient.createNotification` with type `TRANSCRIPT_READY`
  2. Call `emitInboxNotification` with created notification
- **Step 13 (generate-share-content):** After `emitMeetingShareReady`:
  1. Call `InboxClient.createNotification` with type `MEETING_COMPLETED`
  2. Call `emitInboxNotification` with created notification

#### 1.4 Wire calendar reminders (optional for Phase 1)

- **Path:** `src/calendar/calendar-notification.service.ts`
- **Method:** `sendReminder` – after `emitCalendarEventReminder`:
  1. Call `InboxClient.createNotification` (type `SYSTEM` or new `CALENDAR_REMINDER` if added)
  2. Call `emitInboxNotification`

**Note:** Calendar reminders may need a new `UserNotificationType` and migration. Defer or use `SYSTEM` + `sourceType: 'MEETING'` with `sourceId: eventId` for now.

---

### Phase 2: Task-Service – Create Inbox + Notify Meeting-Service

**Goal:** Task-service creates inbox entries and triggers meeting-service to emit.

#### 2.1 Create `InboxClient` (task-service)

- **Path:** `src/common/clients/inbox.client.ts` (or reuse gateway HTTP client pattern)
- **Role:** Call gateway `POST /api/inbox/internal/create`
- **Config:** `API_GATEWAY_URL`, `INTERNAL_SERVICE_KEY`

#### 2.2 Add internal emit endpoint (meeting-service)

- **Path:** `src/internal/internal.controller.ts` (or new module)
- **Endpoint:** `POST /internal/emit-inbox-notification`
- **Auth:** `x-internal-key` header
- **Body:** `{ userId: string, notification: InboxNotification }`
- **Action:** Call `WebSocketService.emitInboxNotification(userId, notification)`

#### 2.3 Call `emitUserNotificationRequested` from task-service

**Suggestions created:**

- **Path:** `src/suggestions/suggestion-generator.service.ts` (or controller)
- **When:** After `generateFromMeeting` returns with `suggestionIds.length > 0`
- **Action:** Use `NotificationGeneratorService.generateSuggestionNotification`, then `InngestService.emitUserNotificationRequested` with:
  - `type: 'SUGGESTION_CREATED'`
  - `sourceType: 'MEETING'`, `sourceId: meetingId`
  - AI-generated `title`, `description`

**Task approved:**

- **Path:** `src/suggestions/suggestion-executor.service.ts` (or equivalent)
- **When:** After successful approve
- **Action:** Use `NotificationGeneratorService.generateTaskUpdateNotification`, then `emitUserNotificationRequested` with:
  - `type: 'TASK_APPROVED'`
  - `sourceType: 'EXTERNAL_TASK'`, `sourceId: externalTaskId`
  - AI-generated `title`, `description`

#### 2.4 Add Inngest consumer (meeting-service)

- **Path:** `src/inngest/workflows/inbox-notification.workflow.ts`
- **Event:** `notification/user-notification.requested`
- **Steps:**
  1. Call gateway `POST /api/inbox/internal/create` with event data
  2. Call `WebSocketService.emitInboxNotification(userId, createdNotification)`

**Alternative:** Task-service calls gateway create directly, then calls meeting-service `POST /internal/emit-inbox-notification` with the created notification. This avoids Inngest for this flow.

---

### Phase 3: Task-Updated (Linear Webhook)

**Goal:** Inbox notifications when Linear tasks are created/updated via webhook.

- **Path:** `src/webhooks/webhook.service.ts` or Linear webhook handler
- **When:** Linear issue created/updated webhook
- **Action:** Resolve `userId` (e.g. assignee or meeting creator), call gateway create + meeting-service emit (or use `emitUserNotificationRequested` + Inngest consumer)

---

## File Checklist

### Meeting-Service

| File | Action |
|------|--------|
| `src/common/clients/inbox.client.ts` | **Create** – Gateway inbox create client |
| `src/websocket/websocket.types.ts` | Add `INBOX_NOTIFICATION`, `InboxNotification` payload type |
| `src/websocket/websocket.service.ts` | Add `emitInboxNotification()` |
| `src/inngest/workflows/meeting-processor.workflow.ts` | Create inbox + emit in steps 7 and 13 |
| `src/inngest/inngest.functions.ts` | Inject `InboxClient` into meeting-processor deps |
| `src/calendar/calendar-notification.service.ts` | (Optional) Create inbox + emit in `sendReminder` |
| `src/inngest/workflows/inbox-notification.workflow.ts` | **Create** – Consume `notification/user-notification.requested` |
| `src/internal/internal.controller.ts` | **Create** (if using direct HTTP) – `POST /internal/emit-inbox-notification` |

### Task-Service

| File | Action |
|------|--------|
| `src/common/clients/inbox.client.ts` | **Create** – Gateway inbox create client |
| `src/suggestions/suggestion-generator.service.ts` | Call `emitUserNotificationRequested` after generate |
| `src/suggestions/suggestion-executor.service.ts` | Call `emitUserNotificationRequested` after approve |
| `src/inngest/inngest.module.ts` | Ensure `notification/user-notification.requested` is in schema |

### Gateway

| File | Action |
|------|--------|
| (none) | No changes – API already exists |

### Optional: New Notification Type

| File | Action |
|------|--------|
| `collabute-gateway/drizzle/XXXX_add_calendar_reminder.sql` | Add `CALENDAR_REMINDER` to `UserNotificationType` enum |
| `collabute-gateway/src/database/schema/enums.ts` | Add to `userNotificationTypeEnum` |
| `collabute-gateway/src/inbox/inbox.types.ts` | Add to `createNotificationSchema` |

---

## Dependency Order

1. **Phase 1** – Meeting-service only. No task-service or Inngest changes. Delivers transcript + share ready in inbox.
2. **Phase 2** – Task-service + meeting-service Inngest consumer. Delivers suggestions + task approved.
3. **Phase 3** – Task-updated from Linear webhooks.

---

## Testing

1. **Unit:** `InboxClient` – mock fetch, assert correct URL/headers/body.
2. **Integration:** Run meeting-processor for a test meeting, verify:
   - Row in `user_notifications`
   - WebSocket `inbox:notification` received by desktop.
3. **E2E:** Record meeting → complete → check inbox in desktop.

---

## Environment Variables

Already required:

- `API_GATEWAY_URL` – meeting-service, task-service
- `INTERNAL_SERVICE_KEY` – meeting-service, task-service, gateway

---

## Risks & Mitigations

| Risk | Mitigation |
|------|------------|
| Gateway create fails | Log, don't block WebSocket emit; desktop can refetch on focus |
| WebSocket user offline | Notification still in DB; desktop fetches on next load |
| Duplicate notifications | Use idempotency (e.g. `sourceType` + `sourceId` + `type` unique) if needed |
| Calendar reminder type | Use `SYSTEM` initially to avoid migration |

---

## Unresolved Questions

1. Add `CALENDAR_REMINDER` to enum now or use `SYSTEM`?
2. Prefer Inngest (`notification/user-notification.requested`) or direct HTTP (`POST /internal/emit-inbox-notification`) for task-service → meeting-service?
3. Should `meeting:share-ready` create a separate notification type (e.g. `MEETING_SHARE_READY`) or reuse `MEETING_COMPLETED`?
