# Agentic Workflows — Complete Implementation Plan

> Transform Collabute from a reactive platform (user asks, system responds) into a proactive intelligence system (system surfaces insights, suggestions, and actions before users ask).

## Design Principles

- **Distributed**: Agent logic lives in existing services — no new microservice
- **Tiered Autonomy**: L0 suggest-only (default) → L1 auto-execute+notify → L2 silent (future)
- **Dual Delivery**: Desktop app (real-time) + Slack (async nudges)
- **Inngest Orchestration**: Event-driven workflows, cron triggers, step functions

---

## Status Legend

- ✅ Complete
- 🔲 Remaining

---

## Shared Infrastructure (Gateway)

### ✅ Agent Preferences Schema

**File**: `src/database/schema/agent-preferences.ts`

`agentPreference` table:

| Column | Type | Description |
|--------|------|-------------|
| id | text (cuid2) | Primary key |
| userId | text (FK → user) | Owner |
| category | text | Agent category (see below) |
| autonomyLevel | integer | 0 = suggest, 1 = auto+notify, 2 = silent |
| enabled | boolean | On/off toggle per category |
| createdAt | timestamp | |
| updatedAt | timestamp | |

Unique constraint: `(userId, category)`

**Agent Categories**:
`pre-meeting-briefing`, `post-meeting-share`, `meeting-quality`, `task-triage`, `stale-task-detection`, `decision-to-task`, `weekly-digest`, `decision-tracker`, `topic-intelligence`

### ✅ Agent Preferences Module

**Files**: `src/agent-preferences/`

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/agent-preferences` | GET | List all preferences (fills defaults for missing) |
| `/api/agent-preferences/:category` | PUT | Update autonomy level and/or enabled |

**Service methods**:
- `listPreferences(userId)` — returns all 9 categories with defaults
- `updatePreference(userId, category, {autonomyLevel?, enabled?})` — upsert
- `isEnabled(userId, category, minLevel)` — check if category is enabled at given level

### ✅ Insight Engine Module

**Files**: `src/insight-engine/`

| Endpoint | Method | Description |
|----------|--------|-------------|
| `/api/insights/decisions` | GET | Decision lifecycle tracker with optional status filter |
| `/api/insights/decisions/:id/timeline` | GET | Decision lifecycle timeline |
| `/api/insights/topics` | GET | Topic clusters (scope=personal|team, days=N) |
| `/api/insights/digest` | GET | Personal weekly digest (days=N) |
| `/api/insights/team` | GET | Team-wide insights (days=N) |

**Services**:
- `DecisionTrackerService` — Neo4j queries for decision lifecycle (made → task-created → in-progress → completed → orphaned)
- `TopicIntelligenceService` — Topic clustering via Neo4j embeddings, recurring/trending/stalled detection
- `DigestGeneratorService` — Personal weekly digest with highlights + recommendations
- `TeamInsightsService` — Meeting efficiency, follow-through rate, member activity, orphaned decisions

---

## Phase 1: Pre-Meeting Briefing

### 🔲 1.1 Briefing Workflow (Meeting Service)

**New files**:
- `src/inngest/workflows/pre-meeting-briefing.workflow.ts`
- `src/meetings/services/briefing-generator.service.ts`

**Trigger**: Inngest cron every 5 minutes

**Flow**:
1. Fetch all calendar events starting in next 15–20 min window
2. For each event, fetch attendees + title + description
3. Query Gateway Neo4j via internal API:
   - Past meetings with same attendees
   - Related topics discussed before
   - Open decisions from previous sessions
   - Pending tasks assigned to attendees
4. LLM generates briefing:
   - "Last time you met with [attendees], you discussed [topics]"
   - "Unresolved from last time: [decisions/items]"
   - "Suggested agenda points: [based on open items]"
5. Publish `meeting.briefing.generated` Inngest event
6. Push briefing to desktop via WebSocket
7. Communication Service delivers Slack DM

### 🔲 1.2 Briefing Card (Desktop App)

**New files**:
- `src/renderer/components/briefing/pre-meeting-briefing-card.tsx`
- `src/renderer/hooks/use-briefing-queries.ts`

**UI**: Notification card that appears 15 min before meetings
- Expandable card with past context, unresolved items, suggested agenda
- Dismiss / "Open in Slack" actions
- Integrates with existing notification system

### 🔲 1.3 Agent Preferences UI (Desktop App)

**New files**:
- `src/renderer/components/settings/agent-settings.tsx`
- `src/renderer/hooks/use-agent-preferences.ts`

**UI**: New "AI Agent" tab in Settings
- Toggle per category (enabled/disabled)
- Autonomy level selector per category (Suggest Only / Auto + Notify)
- Clear descriptions of what each agent does

**IPC Channels**:
- `AGENT_PREFERENCES_LIST` → GET `/api/agent-preferences`
- `AGENT_PREFERENCES_UPDATE` → PUT `/api/agent-preferences/:category`

### 🔲 1.4 Slack Delivery (Communication Service)

**Modified files**:
- Inngest event handler for `meeting.briefing.generated`
- Slack message formatting for briefing content

**Flow**: Subscribe to `meeting.briefing.generated` → format as Slack Block Kit → DM user

---

## Phase 2: Post-Meeting Intelligence

### ✅ 2.1 Auto-Share (Meeting Service)

**Modified**: `src/inngest/workflows/meeting-processor.workflow.ts` (add step)
**New**: `src/meetings/services/share-generator.service.ts`

**Flow**:
1. After meeting processing completes (transcription + topics + decisions done)
2. LLM formats share-ready message: summary + decisions + action items
3. Attendee-aware: different detail levels based on role
4. Check user's `post-meeting-share` autonomy level:
   - L0: Push "Share to Slack?" prompt to desktop via WebSocket
   - L1: Auto-post to relevant Slack channel, notify user it was sent

### ✅ 2.2 Share Prompt (Desktop App)

**New**: `src/renderer/components/meetings/post-meeting-share-modal.tsx`

**UI**: Modal after meeting ends
- Preview of formatted summary
- Channel selector (Slack channels the user belongs to)
- "Share" / "Edit before sharing" / "Skip" buttons

### ✅ 2.3 Meeting Quality Signals (Meeting Service)

**New**: `src/meetings/services/quality-analyzer.service.ts`

**Metrics analyzed**:
- Duration vs decision count ratio
- Topic count vs action items ratio
- Participant balance (who spoke most)
- Unresolved topics carried from previous meetings

**Signals generated**:
- "Long meeting with few decisions — consider timeboxing"
- "Good decision density — 3 decisions in 30 min"
- "3 topics from last meeting still unresolved — consider a follow-up"

**Storage**: Quality signals stored on meeting record in Postgres

### ✅ 2.4 Quality Badge (Desktop App)

**New**: `src/renderer/components/meetings/meeting-quality-badge.tsx`

**UI**: Subtle badge/card on meeting detail view
- Color-coded indicator (green = productive, yellow = could improve, red = needs attention)
- Expandable to see specific signals
- No Slack delivery — desktop only

### ✅ 2.5 Intelligent Task Triage (Task Service)

**New**: `src/suggestions/triage.service.ts`

**Trigger**: After suggestion generation completes (existing Inngest event)

**Flow**:
1. Take generated suggestions from current meeting
2. Fetch context: current Linear sprint, team workload, related Neo4j decisions
3. LLM reranks by urgency/impact
4. Group into tiers: Critical / Should Do / Nice to Have
5. Add triage metadata to suggestion records
6. Publish `suggestions.triaged` → Communication Service

**Autonomy**:
- L0: Show prioritized list in desktop
- L1: Auto-create "Critical" tier tasks in Linear

### ✅ 2.6 Prioritized Suggestions View (Desktop App)

**Modified**: Existing suggestions view
- Group suggestions by triage tier with visual separation
- Critical tier highlighted with urgency indicator
- "Auto-create Critical tasks" toggle (maps to L1 autonomy)

---

## Phase 3: Proactive Task Management

### 🔲 3.1 Stale Task Detection (Task Service)

**New files**:
- `src/inngest/workflows/stale-task-detection.workflow.ts`
- `src/tasks/services/stale-detector.service.ts`

**Trigger**: Daily Inngest cron (morning, per org timezone)

**Flow**:
1. Fetch open Linear tasks per org (>7 days without update)
2. Cross-reference Neo4j: was this task's topic discussed in recent meetings?
3. Categorize:
   - "Discussed but not updated" — mentioned in a meeting but task status unchanged
   - "Forgotten" — not mentioned in any recent meeting, no updates
4. Generate nudge message per task owner
5. Deliver: Slack DM + desktop badge

**Autonomy**: L0 only (never auto-close or auto-modify tasks)

### 🔲 3.2 Stale Tasks Badge (Desktop App)

**New**: `src/renderer/components/tasks/stale-tasks-badge.tsx`

**UI**: Badge on tasks view showing stale count
- Expandable list of stale tasks with categorization
- Quick actions: "Update status" / "Mark as not stale" / "Close"

### 🔲 3.3 Decision-to-Task Pipeline (Task Service)

**New**: `src/suggestions/decision-task-linker.service.ts`

**Trigger**: `meeting.decisions.extracted` Inngest event (fires after decision extraction)

**Flow**:
1. New decision extracted → LLM classifies if it implies actionable work
2. Query Linear: semantic search for related existing task (title/description)
3. If no match → generate task suggestion linked to the decision
4. If match → suggest task update (new context, priority change, reassignment)
5. Store as suggestion with decision reference

**Autonomy**:
- L0: Show as suggestion with decision link
- L1: Auto-create if confidence > 0.95 AND explicit assignment detected in transcript

### 🔲 3.4 Decision-Linked Suggestions (Desktop App)

**Modified**: Suggestion view to show decision linkage
- "From decision: [decision title]" badge on linked suggestions
- Click-through to decision timeline view

---

## Phase 4: Cross-Meeting Intelligence

### 🔲 4.1 Weekly Digest Workflow (Gateway)

**New**: `src/insight-engine/workflows/weekly-digest.workflow.ts`

**Trigger**: Weekly Inngest cron (Monday 8am per user timezone)

**Flow**:
1. For each user in each org:
   - Call `DigestGeneratorService.generatePersonalDigest()`
   - Store digest in Redis (7-day TTL) for desktop retrieval
   - Publish `insight.digest.generated` event
2. Communication Service subscribes → sends Slack DM with formatted digest

### 🔲 4.2 Weekly Digest Card (Desktop App)

**New files**:
- `src/renderer/components/insights/weekly-digest-card.tsx`
- `src/renderer/hooks/use-insight-queries.ts`

**UI**: Card on home/dashboard view
- Week summary: meetings attended, decisions made, tasks completed
- Highlights and recommendations
- Recurring topics callout
- "View details" → expands to full digest

**IPC Channels**:
- `INSIGHTS_DIGEST` → GET `/api/insights/digest`
- `INSIGHTS_DECISIONS` → GET `/api/insights/decisions`
- `INSIGHTS_TOPICS` → GET `/api/insights/topics`
- `INSIGHTS_TEAM` → GET `/api/insights/team`

### 🔲 4.3 Decision Tracker View (Desktop App)

**New**: `src/renderer/components/insights/decision-tracker-view.tsx`

**UI**: Dedicated view accessible from sidebar or insights section
- Decision list grouped by lifecycle status (orphaned, task-created, in-progress, completed)
- Filter by status, date range, decision type
- Click decision → timeline view showing lifecycle events
- Orphaned decisions highlighted with "Create task" action

### 🔲 4.4 Topic Clusters View (Desktop App)

**New**: `src/renderer/components/insights/topic-clusters-view.tsx`

**UI**: Visual topic intelligence
- Topic cards showing: name, meeting count, status (recurring/trending/stalled)
- Stalled topics highlighted with "Schedule dedicated meeting" action
- Click topic → timeline of meetings where discussed + related decisions
- Toggle: personal view vs team view

### 🔲 4.5 Team Insights Tab (Desktop App)

**New**: `src/renderer/components/insights/team-insights-view.tsx`

**UI**: Admin-only tab in insights section
- Meeting efficiency: decisions per meeting, trend over time
- Follow-through rate: % of decisions that became tasks that got completed
- Member activity: who attended most meetings, made most decisions, completed most tasks
- Orphaned decisions list for the whole org
- Weekly team digest

### 🔲 4.6 Topic Intelligence Workflow (Gateway)

**New**: Inngest workflow triggered post-meeting + weekly cron

**Flow**:
1. After new topics extracted from meeting → update topic clusters
2. Weekly: regenerate cluster analysis, detect status changes (new stalled topics, newly resolved)
3. Feed stalled/recurring topics into pre-meeting briefing context

### 🔲 4.7 Team Digest Workflow (Gateway)

**New**: Weekly cron for org-scoped digest

**Flow**:
1. Generate team-level digest via `TeamInsightsService.getTeamInsights()`
2. Post to org's designated Slack channel
3. Store for desktop team insights view

---

## Desktop App — Complete UI Summary

### New Views
| # | Component | Location | Phase |
|---|-----------|----------|-------|
| 1 | Pre-meeting briefing card | Notification / home | Phase 1 |
| 2 | Agent preferences settings | Settings > AI Agent tab | Phase 1 |
| 3 | Post-meeting share modal | After meeting ends | Phase 2 |
| 4 | Meeting quality badge | Meeting detail view | Phase 2 |
| 5 | Prioritized suggestions | Suggestions view (modified) | Phase 2 |
| 6 | Stale tasks badge | Tasks view | Phase 3 |
| 7 | Decision-linked suggestions | Suggestions view (modified) | Phase 3 |
| 8 | Weekly digest card | Home / dashboard | Phase 4 |
| 9 | Decision tracker | New insights section | Phase 4 |
| 10 | Topic clusters | New insights section | Phase 4 |
| 11 | Team insights (admin) | New insights section | Phase 4 |

### New IPC Channels
| Channel | Method | Gateway Endpoint |
|---------|--------|------------------|
| `AGENT_PREFERENCES_LIST` | GET | `/api/agent-preferences` |
| `AGENT_PREFERENCES_UPDATE` | PUT | `/api/agent-preferences/:category` |
| `INSIGHTS_DIGEST` | GET | `/api/insights/digest` |
| `INSIGHTS_DECISIONS` | GET | `/api/insights/decisions` |
| `INSIGHTS_DECISION_TIMELINE` | GET | `/api/insights/decisions/:id/timeline` |
| `INSIGHTS_TOPICS` | GET | `/api/insights/topics` |
| `INSIGHTS_TEAM` | GET | `/api/insights/team` |

### New React Query Hooks
- `useAgentPreferences()` — list preferences
- `useUpdateAgentPreference()` — mutation
- `usePersonalDigest(days?)` — weekly digest
- `useDecisions(status?)` — decision tracker
- `useDecisionTimeline(id)` — decision lifecycle
- `useTopicClusters(scope?, days?)` — topic intelligence
- `useTeamInsights(days?)` — team dashboard

---

## Service Responsibility Map

```
Gateway (this service)
├── Agent Preferences — CRUD for autonomy settings       ✅
├── Insight Engine — Neo4j queries for intelligence       ✅
│   ├── Decision Tracker                                  ✅
│   ├── Topic Intelligence                                ✅
│   ├── Digest Generator                                  ✅
│   └── Team Insights                                     ✅
├── Weekly Digest Workflow (Inngest)                       🔲
├── Topic Intelligence Workflow (Inngest)                  🔲
└── Team Digest Workflow (Inngest)                         🔲

Meeting Service
├── Pre-Meeting Briefing Workflow (Inngest cron)           🔲
├── Post-Meeting Auto-Share (pipeline step)                🔲
└── Meeting Quality Signals (pipeline step)                🔲

Task Service
├── Intelligent Task Triage (post-suggestion)              🔲
├── Stale Task Detection (daily cron)                      🔲
└── Decision-to-Task Pipeline (event-driven)               🔲

Communication Service
├── Briefing Slack delivery                                🔲
├── Digest Slack delivery                                  🔲
├── Stale task nudge delivery                              🔲
└── Auto-share Slack delivery                              🔲

Desktop App
├── Pre-meeting briefing card                              🔲
├── Agent preferences settings tab                         🔲
├── Post-meeting share modal                               🔲
├── Meeting quality badge                                  🔲
├── Prioritized suggestions view                           🔲
├── Stale tasks badge                                      🔲
├── Weekly digest card                                     🔲
├── Decision tracker view                                  🔲
├── Topic clusters view                                    🔲
└── Team insights view (admin)                             🔲
```

---

## Implementation Order

### Phase 1: Foundation + Pre-Meeting Briefing
1. ✅ Create `agent-preferences` schema + module in Gateway
2. ✅ Create `insight-engine` module in Gateway
3. 🔲 Implement pre-meeting briefing workflow in Meeting Service
4. 🔲 Add briefing card to Desktop app
5. 🔲 Add agent preferences UI to Desktop Settings
6. 🔲 Wire Slack delivery via Communication Service

### Phase 2: Post-Meeting Intelligence
7. ✅ Implement post-meeting auto-share in Meeting Service
8. ✅ Implement meeting quality signals in Meeting Service
9. ✅ Implement intelligent task triage in Task Service
10. ✅ Add share prompt + quality badge + prioritized suggestions to Desktop

### Phase 3: Proactive Task Management
11. 🔲 Implement stale task detection workflow in Task Service
12. 🔲 Implement decision-to-task pipeline in Task Service
13. 🔲 Add stale task badge + decision-linked suggestions to Desktop

### Phase 4: Cross-Meeting Intelligence
14. 🔲 Implement weekly digest workflow in Gateway
15. 🔲 Implement decision tracker workflow in Gateway
16. 🔲 Implement topic intelligence workflow in Gateway
17. 🔲 Implement team aggregation workflow in Gateway
18. 🔲 Add digest card, decision tracker, topic clusters, team insights to Desktop
