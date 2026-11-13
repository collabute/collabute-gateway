# Embedding Database Usage Report
**Date**: February 3, 2026 (updated November 13, 2026)  
**Services Analyzed**: Gateway, Meeting, Task, Communication

> **Update, 2026-11-13.** The original report described a dual-storage setup with a Neo4j (later Memgraph) context graph. That graph was removed on 2026-11-12: its data was copied once into PostgreSQL and the graph hosts were deleted. Every embedding now lives in PostgreSQL with pgvector, and the gateway has no graph-database client. The gateway sections below describe the current state; the meeting, task and communication sections keep the original findings, with the graph references corrected. See `docs/platform-architecture.md` §12 for the context graph as it is today.

---

## Summary

| Service | PostgreSQL + pgvector | Graph DB | Purpose |
|---------|----------------------|----------|---------|
| **Gateway** | ✅ YES | ❌ NO (removed 2026-11-12) | All embeddings: decisions, meeting search, documents, company brain, feedback, product insights, user memories |
| **Meeting** | ✅ YES | ❌ NO | Stores meeting summary embeddings in PostgreSQL |
| **Task** | ❌ NO | ❌ NO | Delegates to Gateway via API client |
| **Communication** | ❌ NO | ❌ NO | Delegates to Gateway via API client |

---

## Service 1: collabute-gateway ✅

### PostgreSQL + pgvector
- **Status**: ✅ **USES**
- **Vector Type**: `vector(1536)`, `EMBEDDING_MODEL` (`src/intelligence/ai/model-constants.ts`) through OpenRouter
- **Embedding Service**: `src/intelligence/context-graph/services/embedding.service.ts`
  - Batches of at most 20 texts
  - Redis caching for embeddings (30 days by default)
- **Columns**:

| Column | Schema | Used for |
|--------|--------|----------|
| `context_decisions.embedding` | `src/database/schema/context-memory.ts` | Decisions related to a query |
| `hub_document_sections.embedding` | `src/database/schema/context-memory.ts` | Document search |
| `company_brain_chunks.embedding` | `src/database/schema/context-memory.ts` | Company brain search |
| `meeting_search_chunks.embedding` | `src/database/schema/meeting-search-chunks.ts` | Meeting search (HNSW index, `drizzle/0038`) |
| `feedback_items.embedding` | `src/database/schema/feedback.ts` | Similar feedback |
| `product_insights.embedding` | `src/database/schema/product-insights.ts` | Product insights |
| `user_memories.embedding` | `src/database/schema/user-memories.ts` | Merging reworded memories, ranking and searching memories by meaning |

- **Meeting summaries**: `meeting_summaries.embedding` was dropped in `drizzle/0011`; meetings are found through `meeting_search_chunks`.
- **User memories without an embedding** (written before the column existed, or whose embedding call failed or timed out on save) are embedded by the `embed-user-memories` cron task, at most 2,000 per 15-minute run, or by hand with `scripts/backfill-user-memory-embeddings.ts`.

### Graph database
- **Status**: ❌ **REMOVED** on 2026-11-12. Org memory that lived as graph nodes (decisions, blockers, decision requests, suggestion outcomes, org context, documents, company brain) has its own Postgres tables (`drizzle/0142`); meetings, topics, tasks and participants are read from the tables that own them.
- **Leftovers**: `user_memories.legacy_memgraph_id` and `user_memory_legacy_tombstones` remain from the one-off copy. Dropping them needs a gateway migration.

### Key Files
- `src/intelligence/context-graph/services/embedding.service.ts` - Embedding generation
- `src/intelligence/context-graph/services/context-store.service.ts` - Postgres reads for meetings, decisions, topics and tasks
- `src/intelligence/context-graph/services/context-graph-consumer.service.ts` - Consumes context events, writes to Postgres
- `src/intelligence/user-memory/` - Flow's per-user memories and their embeddings

---

## Service 2: collabute-meeting-service ✅

### PostgreSQL + pgvector
- **Status**: ✅ **USES**
- **Purpose**: Store meeting summary embeddings locally
- **Schema**: `meeting_summaries` table with `embedding` column
- **Vector Type**: `vector(768)` in schema (but gateway uses 1536)
- **Location**: `src/database/schema/summaries.ts`
- **Note**: Schema shows 768 dimensions, but gateway migration uses 1536 - potential inconsistency

### Graph database
- **Status**: ❌ **DOES NOT USE**
- **Architecture**: Publishes context events to Redis; the Gateway consumes them and writes to Postgres
- **Publisher**: `src/context-graph/context-graph-publisher.service.ts`

### Key Files
- `src/database/schema/summaries.ts` - PostgreSQL schema with pgvector
- `src/context-graph/context-graph-publisher.service.ts` - Publishes events to Redis
- `src/ai/meeting-ai.service.ts` - Generates embeddings for meeting summaries

---

## Service 3: collabute-task-management-service ❌

### PostgreSQL + pgvector
- **Status**: ❌ **DOES NOT USE**
- **Note**: No embedding storage in this service

### Graph database
- **Status**: ❌ **DOES NOT USE**
- **Architecture**: Delegates to Gateway via API client
- **Client**: `src/common/clients/gateway-memory.client.ts`
- **Usage**: Calls Gateway's memory injection endpoint for context retrieval

---

## Service 4: collabute-communication-service ❌

### PostgreSQL + pgvector
- **Status**: ❌ **DOES NOT USE**
- **Note**: No embedding storage in this service

### Graph database
- **Status**: ❌ **DOES NOT USE**
- **Architecture**:
  - Publishes context events to Gateway (via Redis)
  - Delegates embedding/memory queries to Gateway via API client
- **Publisher**: `src/context-graph/context-publisher.service.ts`
- **Client**: `src/common/clients/gateway-memory.client.ts`

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                    EMBEDDING ARCHITECTURE                    │
└─────────────────────────────────────────────────────────────┘

PostgreSQL + pgvector (one shared database; schema owned by the Gateway)
├── context_decisions, hub_document_sections, company_brain_chunks
├── meeting_search_chunks, feedback_items, product_insights
└── user_memories

Event Flow:
Gateway / Task / Communication ──► Redis (context-graph-events) ──► Gateway Consumer ──► Postgres

API Delegation:
Task Service ──► Gateway Memory API ──► Postgres
Communication Service ──► Gateway Memory API ──► Postgres
```

---

## Key Findings

### 1. Single Storage
- **PostgreSQL + pgvector** holds every embedding. Similarity is cosine distance (`<=>`) in SQL, filtered by organization or user.

### 2. Service Responsibilities
- **Gateway**: Central hub for all embedding operations
  - Generates embeddings (OpenRouter)
  - Stores them in Postgres
  - Provides context retrieval and memory injection
- **Meeting Service**:
  - Generates embeddings for meeting summaries
  - Stores in PostgreSQL
  - Publishes context events (consumed by the Gateway)
- **Task/Communication Services**:
  - No direct embedding storage
  - Use Gateway's API for context retrieval

### 3. Potential Issues
- **Schema Mismatch** (from the original report): Meeting service schema shows `vector(768)`, while the gateway's `meeting_summaries.embedding` was 1536 before `drizzle/0011` dropped it. Check whether the meeting service still writes that column.

---

## Recommendations

1. **Schema Mismatch**: Align or remove the meeting service's `meeting_summaries.embedding` now that the gateway schema no longer has it
2. **Consistency**: Keep every embedding at 1536 dimensions from `EmbeddingService`
3. **Cleanup**: Drop the user-memory legacy column and tombstone table in a future gateway migration
