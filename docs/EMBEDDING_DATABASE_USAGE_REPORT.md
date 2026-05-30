# Embedding Database Usage Report
**Date**: February 3, 2026  
**Services Analyzed**: Gateway, Meeting, Task, Communication

---

## Summary

| Service | PostgreSQL + pgvector | Neo4j | Purpose |
|---------|----------------------|-------|---------|
| **Gateway** | ✅ YES | ✅ YES | Dual storage: pgvector for summaries, Neo4j for context graph |
| **Meeting** | ✅ YES | ❌ NO | Stores meeting summary embeddings in PostgreSQL |
| **Task** | ❌ NO | ❌ NO | Delegates to Gateway via API client |
| **Communication** | ❌ NO | ❌ NO | Delegates to Gateway via API client |

---

## Service 1: collabute-gateway ✅

### PostgreSQL + pgvector
- **Status**: ✅ **USES**
- **Purpose**: Store meeting summary embeddings
- **Schema**: `meeting_summaries` table with `embedding` column
- **Vector Type**: `vector(1536)` - OpenAI text-embedding-3-large
- **Location**: 
  - Schema: `src/database/schema/summaries.ts`
  - Migration: `drizzle/0005_update_meeting_summary_embedding_dim.sql`
- **Index**: IVFFlat index for cosine similarity search
- **Embedding Service**: `src/context-graph/services/embedding.service.ts`
  - Uses OpenAI API (`text-embedding-3-large`)
  - 1536 dimensions
  - Redis caching for embeddings

### Neo4j
- **Status**: ✅ **USES**
- **Purpose**: Context graph with vector indexes for semantic search
- **Service**: `src/context-graph/neo4j.service.ts`
- **Vector Indexes** (1536 dimensions, cosine similarity):
  1. `meeting_embedding` - Meeting nodes
  2. `decision_embedding` - Decision nodes
  3. `topic_embedding` - Topic nodes
  4. `message_embedding` - Message nodes
- **Graph Schema**: Stores nodes (User, Organization, Meeting, Decision, AITrace, Topic, Message) with relationships
- **Use Cases**:
  - GraphRAG (Graph Retrieval-Augmented Generation)
  - Semantic search across meetings, decisions, topics, messages
  - Context assembly for AI agents
- **Architecture**: 
  - Consumes events from Redis (published by Meeting/Communication services)
  - Writes to Neo4j graph database
  - Provides context retrieval via `GraphRAGService` and `AgentContextService`

### Key Files
- `src/context-graph/neo4j.service.ts` - Neo4j driver wrapper
- `src/context-graph/services/embedding.service.ts` - OpenAI embedding generation
- `src/context-graph/services/graph-rag.service.ts` - Hybrid vector + graph retrieval
- `src/context-graph/services/context-graph-consumer.service.ts` - Consumes events, writes to Neo4j
- `src/database/schema/summaries.ts` - PostgreSQL schema with pgvector

---

## Service 2: collabute-meeting-service ✅

### PostgreSQL + pgvector
- **Status**: ✅ **USES**
- **Purpose**: Store meeting summary embeddings locally
- **Schema**: `meeting_summaries` table with `embedding` column
- **Vector Type**: `vector(768)` in schema (but gateway uses 1536)
- **Location**: `src/database/schema/summaries.ts`
- **Note**: Schema shows 768 dimensions, but gateway migration uses 1536 - potential inconsistency

### Neo4j
- **Status**: ❌ **DOES NOT USE DIRECTLY**
- **Architecture**: Publishes events to Redis, Gateway consumes and writes to Neo4j
- **Publisher**: `src/context-graph/context-graph-publisher.service.ts`
- **Events Published**:
  - Meeting completed events
  - Decision extracted events
  - Chat completed events

### Key Files
- `src/database/schema/summaries.ts` - PostgreSQL schema with pgvector
- `src/context-graph/context-graph-publisher.service.ts` - Publishes events to Redis
- `src/ai/meeting-ai.service.ts` - Generates embeddings for meeting summaries

---

## Service 3: collabute-task-management-service ❌

### PostgreSQL + pgvector
- **Status**: ❌ **DOES NOT USE**
- **Note**: No embedding storage in this service

### Neo4j
- **Status**: ❌ **DOES NOT USE**
- **Architecture**: Delegates to Gateway via API client
- **Client**: `src/common/clients/gateway-memory.client.ts`
- **Usage**: Calls Gateway's memory injection endpoint for context retrieval

### Key Files
- `src/common/clients/gateway-memory.client.ts` - Gateway API client for memory/embeddings

---

## Service 4: collabute-communication-service ❌

### PostgreSQL + pgvector
- **Status**: ❌ **DOES NOT USE**
- **Note**: No embedding storage in this service

### Neo4j
- **Status**: ❌ **DOES NOT USE DIRECTLY**
- **Architecture**: 
  - Publishes context events to Gateway (via Redis)
  - Delegates embedding/memory queries to Gateway via API client
- **Publisher**: `src/context-graph/context-publisher.service.ts`
- **Client**: `src/common/clients/gateway-memory.client.ts`

### Key Files
- `src/context-graph/context-publisher.service.ts` - Publishes events to Redis
- `src/common/clients/gateway-memory.client.ts` - Gateway API client for memory/embeddings

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────┐
│                    EMBEDDING ARCHITECTURE                    │
└─────────────────────────────────────────────────────────────┘

PostgreSQL + pgvector (Gateway & Meeting Service)
├── Gateway: meeting_summaries.embedding (vector(1536))
└── Meeting: meeting_summaries.embedding (vector(768) - schema mismatch?)

Neo4j (Gateway Only)
├── Meeting nodes with embedding property
├── Decision nodes with embedding property
├── Topic nodes with embedding property
└── Message nodes with embedding property

Event Flow:
Meeting Service ──► Redis ──► Gateway Consumer ──► Neo4j
Communication Service ──► Redis ──► Gateway Consumer ──► Neo4j

API Delegation:
Task Service ──► Gateway Memory API ──► Neo4j/PostgreSQL
Communication Service ──► Gateway Memory API ──► Neo4j/PostgreSQL
```

---

## Key Findings

### 1. Dual Storage Strategy
- **PostgreSQL + pgvector**: Used for structured meeting summary embeddings (relational data)
- **Neo4j**: Used for graph-based context with vector indexes (relationships, semantic search)

### 2. Service Responsibilities
- **Gateway**: Central hub for all embedding operations
  - Generates embeddings (OpenAI)
  - Stores in both PostgreSQL and Neo4j
  - Provides GraphRAG and context retrieval
- **Meeting Service**: 
  - Generates embeddings for meeting summaries
  - Stores in PostgreSQL
  - Publishes events for Neo4j (via Gateway)
- **Task/Communication Services**: 
  - No direct embedding storage
  - Use Gateway's API for context retrieval

### 3. Potential Issues
- **Schema Mismatch**: Meeting service schema shows `vector(768)` but gateway uses `vector(1536)`
  - Gateway migration: `drizzle/0005_update_meeting_summary_embedding_dim.sql` updates to 1536
  - Meeting service schema: Still shows 768 dimensions
  - **Recommendation**: Update meeting service schema to match gateway (1536)

### 4. Embedding Dimensions
- **PostgreSQL (Gateway)**: 1536 dimensions (text-embedding-3-large)
- **PostgreSQL (Meeting)**: 768 dimensions in schema (inconsistent)
- **Neo4j**: 1536 dimensions (text-embedding-3-large)

---

## Recommendations

1. **Fix Schema Mismatch**: Update meeting service schema to use `vector(1536)` to match gateway
2. **Documentation**: Document the dual-storage strategy (PostgreSQL for structured, Neo4j for graph)
3. **Consistency**: Ensure all services use the same embedding dimensions (1536)
4. **Monitoring**: Track embedding generation and storage across both databases
