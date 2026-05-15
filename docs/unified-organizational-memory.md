# Unified Organizational Memory Architecture

## What We Built

A system that makes Collabute's AI **learn from your organization over time**. Every meeting, decision, message, and interaction feeds into a knowledge graph that gets smarter the more you use it. AI responses become more relevant, suggestions more accurate, and insights more actionable — automatically.

---

## User-Facing Features

### 1. Smarter AI Across Every Touchpoint

Every AI interaction in Collabute is now enriched with organizational memory. The system selects the right context based on what you're doing:

| What You're Doing | What the AI Now Knows |
|---|---|
| Chatting during a meeting | Your org's terminology, related past decisions, your open tasks, topics from prior meetings |
| Asking a question (Q&A) | Decisions from other meetings on the same topic, cross-meeting references |
| Getting a meeting summary | Your org's preferred terminology, related past meeting summaries |
| Auto-generated meeting titles | Recent meeting naming patterns for consistency |
| Topic extraction | Existing org topics (reuses names instead of creating duplicates) |
| Decision extraction | Org's decision framework, existing decisions (avoids duplicates) |
| Slack suggestion crafting | Your personal communication preferences, recent decisions, channel context |
| Message importance evaluation | Active org topics, recent decisions, active projects |
| Calendar reminders | Attendee pending tasks, recent decisions for meeting prep |

**How it works for users**: You don't configure anything. The AI just gets better. Summaries use your team's language. Suggestions align with how you actually work. Duplicate topics stop appearing.

### 2. Organizational Learning (Auto-Pilot)

The system learns three things about your organization, automatically:

**Terminology & Topics** — After every 5 meetings, the system recalculates your org's most common topics and terminology. These are injected into AI prompts so the AI speaks your language.

**Communication Preferences** — After every 10 suggestion reviews (sent or skipped), the system learns which types of suggestions your team finds valuable. Rules that get consistently skipped are suppressed. Rules with high acceptance get boosted priority.

**Decision Framework** — After every 3 decisions extracted, the system learns your org's decision-making patterns (types of decisions, confidence levels). This helps the AI recognize future decisions more accurately.

### 3. Per-User Preference Learning

Each user's interaction with Slack suggestions teaches the system their preferences:

- **Suppressed rules**: If you skip a certain suggestion type more than 85% of the time (with at least 5 interactions), that rule is suppressed for you.
- **Boosted rules**: If you accept a rule more than 85% of the time, it gets priority.
- **Acceptance rates**: Per-rule acceptance rates are tracked and fed back into suggestion generation.

This means two users in the same org can receive different suggestion priorities based on their individual behavior.

### 4. Intelligent Memory Retention

Not all data is equal. The system assigns importance weights and retention tiers:

| Data Type | Weight | Tier | Retention |
|---|---|---|---|
| Decisions (high confidence) | 0.6–1.0 | Long-term | 120 days |
| Productive meetings | 0.8 | Long-term | 120 days |
| Suggestion feedback (Outcomes) | 0.8 | Long-term | 120 days |
| Moderate meetings | 0.5 | Short-term | 10 days |
| Routine messages | varies | varies | 10–120 days |
| Transcript segments | 0.3 | Short-term | 10 days |
| AI traces & tool calls | 0.2 | Short-term | 10 days |

**Promotion**: If a short-term memory gets referenced by the AI (used as context), it's automatically promoted to long-term. Information that proves useful sticks around.

**Cleanup**: A daily job (3 AM) removes expired nodes. A weekly job recalculates topic weights based on mention frequency.

### 5. Memory Analytics Dashboard

New API endpoints expose how the memory system is performing:

#### Organization Memory Profile
`GET /api/insights/memory/profile`

Shows what the system has learned about your organization:
- Learned terminology and common topics
- Decision-making framework
- Communication preferences and priority bias

#### Memory Health
`GET /api/insights/memory/health`

Shows the state of your knowledge graph:
- Total nodes by type (meetings, decisions, tasks, topics, etc.)
- Tier distribution (how much is long-term vs short-term)
- Embedding coverage (how much data supports semantic search)
- Nodes expiring in the next 7 days

#### Feedback Analytics
`GET /api/insights/memory/feedback?days=30`

Shows how your team interacts with suggestions:
- Overall acceptance rate
- Per-rule breakdown (which suggestion rules are effective, which aren't)


#### Preference Drift
`GET /api/insights/memory/drift?days=30`

Detects changes in team behavior over time:
- Rules that are improving (team accepting more)
- Rules that are declining (team skipping more)
- Stable rules

#### Full Dashboard
`GET /api/insights/memory`

Combines all of the above in a single response.

### 6. Semantic Search Across Domains

The system generates 1536-dimensional vector embeddings for meetings, decisions, and topics. This enables:

- **Cross-meeting discovery**: "What did we decide about X?" finds relevant decisions even if the exact words differ.
- **Cross-domain context**: A chat question about a task can surface related meeting decisions and topic history.
- **Embedding caching**: Same text always produces the same embedding (permanent Redis cache), so repeated queries are instant.

### 7. Suggestion Feedback Loop

When a Slack suggestion is sent or skipped:

1. The action is recorded as an `Outcome` node in the context graph with the specific `ruleId`
2. The user's per-rule acceptance rates are updated
3. After 10 reviews, the org's communication preferences are recalculated
4. Future suggestions are filtered/boosted based on learned preferences

This creates a closed loop: suggestions → user feedback → preference learning → better suggestions.

---

## Internal API Endpoints (For Microservices)

These endpoints are used by the meeting-service, communication-service, and task-service:

| Endpoint | Purpose |
|---|---|
| `POST /internal/context/embed` | Generate 1536-dim embeddings for up to 20 texts |
| `POST /internal/context/memory` | Get intent-specific context for AI prompts |
| `POST /internal/context/suggestion-feedback` | Record suggestion sent/skipped events |

The memory endpoint accepts an `intentType` parameter that determines which slice of the knowledge graph is returned. 12 intent types are supported, each optimized for its specific AI use case.

---

## Architecture Overview

```
                 ┌─────────────────────────────────┐
                 │     AI Touchpoints (12 types)    │
                 │  chat, qa, summary, title, ...   │
                 └──────────────┬──────────────────┘
                                │
                    POST /internal/context/memory
                                │
                 ┌──────────────▼──────────────────┐
                 │       MemoryInjectorService      │
                 │   Routes to intent-specific      │
                 │   handlers, assembles context     │
                 └──┬───────┬────────┬──────┬──────┘
                    │       │        │      │
         ┌──────────▼┐  ┌──▼────┐  ┌▼────┐ ┌▼──────────────┐
         │ Memory    │  │Redis  │  │OAI  │ │OrgContext      │
         │ Graph DB  │  │Cache  │  │Embed│ │Service         │
         │           │  │       │  │     │ │(auto-learning) │
         └───────────┘  └───────┘  └─────┘ └────────────────┘
                                              │
                              ┌────────────────┤
                              │                │
                    ┌─────────▼────┐  ┌────────▼─────────┐
                    │UserPreference│  │MemoryLifecycle   │
                    │Service       │  │Service           │
                    │(per-user     │  │(cleanup, promote,│
                    │ rule prefs)  │  │ weight recalc)   │
                    └──────────────┘  └──────────────────┘
```

## Files Changed

### New Files (6)
| File | Purpose |
|---|---|
| `src/context-graph/interfaces/memory-injection.interface.ts` | Types for memory injection request/response, 12 intent types |
| `src/context-graph/services/embedding.service.ts` | OpenAI embedding generation with Redis cache |
| `src/context-graph/services/memory-injector.service.ts` | Core orchestrator — routes intents to context fetchers |
| `src/context-graph/services/memory-lifecycle.service.ts` | Cron cleanup, promotion, weight recalculation |
| `src/context-graph/services/org-context.service.ts` | Auto-learning org patterns from graph data |
| `scripts/migrate-embeddings.ts` | One-time migration of existing embeddings to 1536-dim |

### New Files — Phase 4-5 (2)
| File | Purpose |
|---|---|
| `src/context-graph/interfaces/user-preference.interface.ts` | Per-user preference tracking types |
| `src/context-graph/services/user-preference.service.ts` | Aggregates Outcome nodes into user preference profiles |
| `src/insight-engine/services/memory-analytics.service.ts` | Dashboard analytics: health, feedback, drift |

### Modified Files (9)
| File | Change |
|---|---|
| `src/config/config.types.ts` | Added `OPENAI_API_KEY` |
| `src/context-graph/context-graph.module.ts` | Registered all new services |
| `src/context-graph/interfaces/context-node.interface.ts` | Added memory weight/tier/expiry to all nodes, OrganizationContext type |
| `src/context-graph/interfaces/index.ts` | Re-exports for new interfaces |
| `src/context-graph/internal-context.controller.ts` | 3 new internal endpoints (embed, memory, suggestion-feedback) |
| `src/context-graph/neo4j.service.ts` | Provider-aware graph service with constraints + expiry indexes for TTL cleanup |
| `src/context-graph/services/context-graph-consumer.service.ts` | Memory weights on all node creation, suggestion feedback handler |
| `src/context-graph/services/index.ts` | Re-exports for new services |
| `src/database/schema/summaries.ts` | Updated embedding dimension |
| `src/insight-engine/insight-engine.types.ts` | Added memory analytics types |
| `src/insight-engine/insight-engine.controller.ts` | 5 new memory analytics endpoints |
| `src/insight-engine/insight-engine.module.ts` | Registered MemoryAnalyticsService |
