# Neo4j Enterprise Context Graph

> Legacy note: new self-hosted deployments use Memgraph Community through the provider-aware context graph service. See `docs/memgraph-context-graph-migration.md` for the current deployment and migration runbook.

## Overview

The Neo4j Enterprise Context Graph stores user actions, decisions, AI traces, and organizational alignment data across all Collabute microservices. It enables intelligent context retrieval for AI agents via GraphRAG (Graph-based Retrieval Augmented Generation) patterns.

---

## Architecture

```
┌─────────────────────────────────────────────────────────────────────────┐
│                      EVENT FLOW ARCHITECTURE                             │
└─────────────────────────────────────────────────────────────────────────┘

  ┌─────────────────┐   ┌─────────────────┐   ┌─────────────────┐
  │ Meeting Service │   │  Task Service   │   │  Comm Service   │
  └────────┬────────┘   └────────┬────────┘   └────────┬────────┘
           │                     │                     │
           │ meeting.completed   │ suggestion.reviewed │ slack.conversation
           │ decision.extracted  │                     │ slack.agent.completed
           │ chat.completed      │                     │ decision.extracted
           │                     │                     │
           └──────────┬──────────┴──────────┬──────────┘
                      │                     │
                      ▼                     ▼
           ┌─────────────────────────────────────────┐
           │         Redis Pub/Sub Channel           │
           │       "context-graph-events"            │
           └─────────────────────────────────────────┘
                              │
                              ▼
           ┌─────────────────────────────────────────┐
           │   Gateway: ContextGraphConsumerService  │
           │         (subscribes on startup)         │
           └────────────────────┬────────────────────┘
                                │
                                ▼
           ┌─────────────────────────────────────────┐
           │              Neo4j Aura                 │
           │        (Managed Graph Database)         │
           └─────────────────────────────────────────┘
```

### Why Redis Pub/Sub?

- **Decoupling**: Services don't need to know about Neo4j or the Gateway
- **Resilience**: If Neo4j is down, events queue in Redis
- **Simplicity**: Services just publish JSON events
- **Existing Infrastructure**: Redis already used for caching

---

## Graph Data Model

```
┌─────────────────────────────────────────────────────────────────────────┐
│                         GRAPH DATA MODEL                                 │
└─────────────────────────────────────────────────────────────────────────┘

                    ┌──────────────┐
                    │ Organization │
                    └──────┬───────┘
                           │ MEMBER_OF
                    ┌──────▼───────┐
                    │     User     │───────┐
                    └──────┬───────┘       │
           ┌───────────────┼───────────────┤
           │ ATTENDED      │ MADE          │ ASSIGNED_TO
    ┌──────▼───────┐ ┌─────▼──────┐ ┌──────▼───────┐
    │   Meeting    │ │  Decision  │ │    Task      │
    └──────┬───────┘ └─────┬──────┘ └──────────────┘
           │               │ MADE_DURING      ▲
           │ HAS_SEGMENT   │                  │ CREATED_FROM
    ┌──────▼───────┐       └──────────────────┘
    │   Segment    │
    └──────────────┘

    ┌──────────────┐         ┌──────────────┐
    │ Conversation │◄────────│   AITrace    │
    │   (Slack)    │ CONTEXT │              │
    └──────────────┘         └──────┬───────┘
                                    │ INVOKED
                             ┌──────▼───────┐
                             │   ToolCall   │
                             └──────────────┘
```

### Core Nodes

| Node | Purpose | Key Properties |
|------|---------|----------------|
| `User` | Platform users | id, email, name, embedding |
| `Organization` | Tenant isolation | id, name, slug |
| `Meeting` | Recorded meetings | id, title, summary, embedding, status |
| `Decision` | Extracted decisions | id, title, description, decisionType, confidence, embedding |
| `Task` | Created tasks | id, externalId, externalKey, title, status, priority |
| `Conversation` | Slack threads | id, channelId, threadTs, channelType |
| `AITrace` | AI agent executions | id, model, input, output, duration, tokens |
| `ToolCall` | Tools invoked by AI | id, toolName, arguments, result, success |
| `Topic` | Semantic topics | id, name, embedding |
| `Outcome` | Suggestion results | id, action, modifications, rejectionReason |

### Key Relationships

| Relationship | From | To | Purpose |
|--------------|------|-----|---------|
| `MEMBER_OF` | User | Organization | Tenant membership |
| `ATTENDED` | User | Meeting | Meeting participation |
| `MADE` | User | Decision | Decision ownership |
| `MADE_DURING` | Decision | Meeting | Decision context |
| `CREATED_FROM` | Task | Decision | Decision → Task lineage |
| `HAS_SEGMENT` | Meeting | Segment | Transcript segments |
| `ASSIGNED_TO` | User | Task | Task assignment |
| `CONTEXT` | AITrace | Conversation | Slack conversation context |
| `INVOKED` | AITrace | ToolCall | Tool usage tracking |

---

## Event Types

| Event | Source Service | Neo4j Result |
|-------|---------------|--------------|
| `meeting.completed` | Meeting | Meeting + Segment nodes |
| `decision.extracted` | Meeting/Comm | Decision node linked to Meeting or Slack |
| `chat.completed` | Meeting | AITrace + ToolCall nodes |
| `suggestion.reviewed` | Task | Outcome node with modification patterns |
| `slack.conversation.created` | Communication | Conversation node |
| `slack.agent.completed` | Communication | AITrace with Slack metadata |

---

## GraphRAG Retrieval Pattern

The hybrid retrieval system combines vector similarity with graph traversal:

```
┌─────────────────────────────────────────────────────────────────────────┐
│                     GRAPHRAG RETRIEVAL FLOW                              │
└─────────────────────────────────────────────────────────────────────────┘

 User Query: "What did we decide about the API design?"
                    │
                    ▼
 ┌──────────────────────────────────────┐
 │ STEP 1: VECTOR SIMILARITY SEARCH     │
 │                                      │
 │ CALL db.index.vector.queryNodes(     │
 │   'decision_embedding', 10,          │
 │   $queryEmbedding                    │
 │ ) YIELD node, score                  │
 │ WHERE score > 0.7                    │
 └──────────────────┬───────────────────┘
                    │ Seed Nodes (Decisions about API)
                    ▼
 ┌──────────────────────────────────────┐
 │ STEP 2: GRAPH TRAVERSAL (2 hops)     │
 │                                      │
 │ MATCH (d:Decision)-[:MADE_DURING]-   │
 │       ->(m:Meeting)                  │
 │ MATCH (u:User)-[:MADE]->(d)          │
 │ OPTIONAL MATCH (t:Task)-[:CREATED_   │
 │                FROM]->(d)            │
 └──────────────────┬───────────────────┘
                    │ Expanded Context
                    ▼
 ┌──────────────────────────────────────┐
 │ STEP 3: RELEVANCE SCORING            │
 │                                      │
 │ Score = vectorScore * 0.4            │
 │       + recencyScore * 0.3           │
 │       + relationshipWeight * 0.3     │
 └──────────────────┬───────────────────┘
                    │ Ranked Results
                    ▼
 ┌──────────────────────────────────────┐
 │ STEP 4: CONTEXT ASSEMBLY             │
 │                                      │
 │ Format for LLM consumption:          │
 │ - Relevant meetings with summaries   │
 │ - Decisions with who made them       │
 │ - Related tasks and their status     │
 │ - User context (recent activity)     │
 └──────────────────────────────────────┘
```

### Scoring Formula

```typescript
score = (vectorScore * 0.4) + (recencyScore * 0.3) + (relationshipWeight * 0.3)
```

- **vectorScore**: Cosine similarity from embedding search (0-1)
- **recencyScore**: Decay based on age (newer = higher)
- **relationshipWeight**: Based on relationship type importance

---

## Vector Indexes

All embeddings use 1536 dimensions (OpenAI text-embedding-3-small) with cosine similarity:

| Index Name | Node | Purpose |
|------------|------|---------|
| `meeting_embedding` | Meeting | Find relevant meetings by topic |
| `decision_embedding` | Decision | Semantic search for past decisions |
| `topic_embedding` | Topic | Find related discussion topics |
| `message_embedding` | Message | Search Slack message content |

### Cypher Index Creation

```cypher
CREATE VECTOR INDEX meeting_embedding IF NOT EXISTS
FOR (m:Meeting) ON m.embedding
OPTIONS {indexConfig: {
  `vector.dimensions`: 1536,
  `vector.similarity_function`: 'cosine'
}}
```

---

## Service Touchpoints

### Gateway (Central Hub)

```
src/context-graph/
├── neo4j.service.ts              # Driver wrapper, schema init
├── context-graph.module.ts       # NestJS module registration
├── internal-context.controller.ts # Service-to-service API
├── interfaces/
│   └── context-event.interface.ts # Event type definitions
└── services/
    ├── context-graph-consumer.service.ts  # Redis subscriber → Neo4j
    ├── graph-rag.service.ts               # Hybrid retrieval
    └── agent-context.service.ts           # Context assembly for AI
```

### Meeting Service (Primary Event Source)

```
src/context-graph/
├── context-graph-publisher.service.ts  # Publishes events to Redis
└── decision-extractor.service.ts       # AI extracts decisions from transcripts
```

**Integration in `chat.service.ts`:**
```typescript
// Fetch context before AI processing
const graphContext = await this.fetchGraphContext(meeting, conversationHistory);

// After AI completes, record the trace
await this.contextPublisher.publishChatCompleted({
  traceId,
  meetingId: meeting.id,
  organizationId: meeting.organizationId,
  userId,
  model: 'claude-3-5-sonnet',
  input: userMessage,
  output: response.content,
  toolCalls: trackedToolCalls,
  contextSources: usedContextSources,
});
```

### Task Service (Suggestion Learning)

```
src/context-graph/
└── context-publisher.service.ts  # Publishes suggestion.reviewed events
```

**Integration in `suggestion-executor.service.ts`:**
```typescript
// After user approves/rejects suggestion
void this.contextPublisher.publishSuggestionReviewed({
  suggestionId,
  action: 'approved',
  modifications: { titleModified: true, priorityModified: false, ... },
  createdExternalTaskId: result.externalTaskId,
});
```

### Communication Service (Slack Context)

```
src/context-graph/
├── context-publisher.service.ts       # Slack conversation/agent events
└── slack-decision-extractor.service.ts # Decision extraction from Slack
```

---

## Slack Decision Extraction

Decisions can be marked in Slack using reaction emojis:

| Emoji | Names |
|-------|-------|
| :white_check_mark: | `white_check_mark` |
| :heavy_check_mark: | `heavy_check_mark` |
| :ballot_box_with_check: | `ballot_box_with_check` |
| Custom | `decision`, `agreed` |

### Flow

```
┌─────────────────────────────────────────────────────────────────────────┐
│                   SLACK DECISION EXTRACTION FLOW                         │
└─────────────────────────────────────────────────────────────────────────┘

  User adds ✅ reaction to message
              │
              ▼
  ┌─────────────────────────────┐
  │ SlackEventsService receives │
  │ reaction_added event        │
  └──────────────┬──────────────┘
                 │
                 ▼
  ┌─────────────────────────────┐
  │ Emit slack/decision.marked  │
  │ event to Inngest            │
  └──────────────┬──────────────┘
                 │
                 ▼
  ┌─────────────────────────────┐
  │ handleSlackDecisionMarked   │
  │ Inngest function triggers   │
  └──────────────┬──────────────┘
                 │
                 ▼
  ┌─────────────────────────────┐
  │ POST /internal/slack/       │
  │ extract-decisions           │
  └──────────────┬──────────────┘
                 │
                 ▼
  ┌─────────────────────────────┐
  │ SlackDecisionExtractor      │
  │ - Fetch thread messages     │
  │ - AI extraction (Claude)    │
  │ - Publish decision.extracted│
  └──────────────┬──────────────┘
                 │
                 ▼
  ┌─────────────────────────────┐
  │ Gateway consumer creates    │
  │ Decision node with          │
  │ sourceType: 'slack'         │
  └─────────────────────────────┘
```

---

## Use Cases

| Use Case | How It Works |
|----------|--------------|
| **Meeting Context Injection** | Before AI responds in chat, GraphRAG fetches relevant past decisions and meetings |
| **Decision Tracking** | Decisions extracted from meetings/Slack linked to who made them and when |
| **Suggestion Learning** | Track which suggestions users accept/reject + modifications → improve future suggestions |
| **Cross-Service Context** | AI in Meeting Service can query Slack conversations for context |
| **Audit Trail** | Every AI trace recorded with tool calls and context sources used |

---

## Data Flow Example

When a user asks the AI "What did we decide about authentication?":

1. **Meeting Service** calls Gateway internal API:
   ```
   GET /internal/context/query?q=authentication+decisions
   ```

2. **GraphRAG Service** generates embedding for query

3. **Vector Search** finds Decision nodes with similar embeddings:
   ```cypher
   CALL db.index.vector.queryNodes('decision_embedding', 10, $embedding)
   YIELD node, score
   WHERE node.organizationId = $orgId AND score > 0.7
   RETURN node, score
   ```

4. **Graph Traversal** expands to find related context:
   ```cypher
   MATCH (d:Decision)-[:MADE_DURING]->(m:Meeting)
   MATCH (u:User)-[:MADE]->(d)
   OPTIONAL MATCH (t:Task)-[:CREATED_FROM]->(d)
   RETURN d, m, u, t
   ```

5. **Context Assembly** formats results for LLM:
   ```typescript
   {
     relevantMeetings: [...],
     recentDecisions: [...],
     relatedTasks: [...],
     userContext: {...}
   }
   ```

6. **AI Response** uses this context to answer accurately

7. **Trace Recording** logs the full interaction back to Neo4j

---

## Environment Variables

```env
# Neo4j Aura (managed cloud)
NEO4J_URI=neo4j+s://xxx.databases.neo4j.io
NEO4J_USERNAME=neo4j
NEO4J_PASSWORD=xxx
```

---

## Key Cypher Queries

### Meeting Context for Chat

```cypher
CALL db.index.vector.queryNodes('meeting_embedding', 5, $embedding)
YIELD node AS meeting, score
WHERE meeting.organizationId = $orgId AND score > 0.7
MATCH (meeting)-[:HAS_SEGMENT]->(segment)
OPTIONAL MATCH (decision)-[:MADE_DURING]->(meeting)
RETURN meeting, collect(segment) AS segments, collect(decision) AS decisions
```

### User Context

```cypher
MATCH (u:User {id: $userId})
OPTIONAL MATCH (u)-[:ATTENDED]->(m:Meeting)
WHERE m.endTime > datetime() - duration('P7D')
OPTIONAL MATCH (u)-[:ASSIGNED_TO]->(t:Task)
WHERE t.status IN ['TODO', 'IN_PROGRESS']
RETURN u, collect(DISTINCT m) AS recentMeetings, collect(DISTINCT t) AS activeTasks
```

### Decision Lineage

```cypher
MATCH (d:Decision {id: $decisionId})
OPTIONAL MATCH (d)-[:MADE_DURING]->(m:Meeting)
OPTIONAL MATCH (u:User)-[:MADE]->(d)
OPTIONAL MATCH (t:Task)-[:CREATED_FROM]->(d)
RETURN d, m, u, collect(t) AS tasks
```

---

## Schema Initialization

The Gateway's `neo4j.service.ts` creates all constraints and indexes on startup:

```typescript
// Unique constraints
CREATE CONSTRAINT user_id IF NOT EXISTS FOR (u:User) REQUIRE u.id IS UNIQUE
CREATE CONSTRAINT meeting_id IF NOT EXISTS FOR (m:Meeting) REQUIRE m.id IS UNIQUE
CREATE CONSTRAINT decision_id IF NOT EXISTS FOR (d:Decision) REQUIRE d.id IS UNIQUE
// ... more constraints

// B-tree indexes for filtering
CREATE INDEX user_org IF NOT EXISTS FOR (u:User) ON (u.organizationId)
CREATE INDEX meeting_org_status IF NOT EXISTS FOR (m:Meeting) ON (m.organizationId, m.status)
CREATE INDEX decision_org IF NOT EXISTS FOR (d:Decision) ON (d.organizationId)

// Vector indexes for semantic search
CREATE VECTOR INDEX meeting_embedding IF NOT EXISTS ...
CREATE VECTOR INDEX decision_embedding IF NOT EXISTS ...
```

---

## Graceful Degradation

All services handle Neo4j unavailability gracefully:

- **Gateway**: Logs warning, skips graph operations
- **Meeting Service**: Continues without context enrichment
- **Task Service**: Publishes events to Redis (queued for later)
- **Communication Service**: Functions normally, events buffered

```typescript
if (!this.redis.isAvailable()) {
  this.logger.warn('Redis not available - context event not published');
  return;
}
```
